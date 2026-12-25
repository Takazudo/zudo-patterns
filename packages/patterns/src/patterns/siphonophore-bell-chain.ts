import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  paletteAt,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'chainCount',
    label: 'Colony Chains',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'bellSpacing',
    label: 'Bell Spacing',
    min: 0.4,
    max: 1.2,
    step: 0.01,
    defaultValue: 0.72,
  },
  {
    type: 'slider',
    key: 'bellTaper',
    label: 'Bell Taper',
    min: 0.25,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'stemWidth',
    label: 'Stem Width',
    min: 0.03,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam({ label: 'Colony Granularity' }),
];

interface ChainGeometry {
  readonly baseX: number;
  readonly phase: number;
  readonly secondaryPhase: number;
  readonly sway: number;
  readonly frequency: number;
  readonly offset: number;
}

function chainX(chain: ChainGeometry, y: number, height: number, originY = 0): number {
  const normalizedY = (y - originY) / Math.max(1, height);
  return chain.baseX
    + Math.sin(normalizedY * TWO_PI * chain.frequency + chain.phase) * chain.sway
    + Math.sin(normalizedY * TWO_PI * 2.3 + chain.secondaryPhase) * chain.sway * 0.28;
}

function traceStem(
  ctx: CanvasRenderingContext2D,
  chain: ChainGeometry,
  height: number,
  guard: number,
  originY = 0,
): void {
  const segmentCount = Math.max(28, Math.ceil(height / 5));
  ctx.beginPath();
  for (let segment = 0; segment <= segmentCount; segment++) {
    const y = originY - guard + (segment / segmentCount) * (height + guard * 2);
    const x = chainX(chain, y, height, originY);
    if (segment === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

/**
 * Siphonophore Bell Chain — several uninterrupted colonial stems carry
 * alternating translucent nectophore bells. Every bell begins on its stem and
 * the stem is re-drawn over the colony, preventing a field of detached jelly
 * icons even when spacing or taper is pushed to its extremes.
 */
// scheme-mode: indexed — water, stem, bell membrane, rim, canal, and opening use fixed slots
export const siphonophoreBellChain: PatternGenerator = {
  name: 'siphonophore-bell-chain',
  schemeMode: 'indexed',
  displayName: 'Siphonophore Bell Chain',
  description:
    'Continuous vertical colonial stems carry repeated translucent swimming bells, inner canals, and alternating apertures as four gently swaying siphonophore chains.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const chainCount = Math.max(
      1,
      Math.round(getParam(options, paramDefs, 'chainCount') * granularity),
    );
    const bellSpacing = getParam(options, paramDefs, 'bellSpacing');
    const bellTaper = getParam(options, paramDefs, 'bellTaper');
    const stemWidth = getParam(options, paramDefs, 'stemWidth');
    const background = paletteAt(colorScheme, 0);
    const stemColor = paletteAt(colorScheme, 1);
    const rimColor = paletteAt(colorScheme, 3);
    const canalColor = paletteAt(colorScheme, 5);
    const apertureColor = paletteAt(colorScheme, 7);

    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const columnWidth = logicalWidth / chainCount;
    const spacingPx = Math.max(4.5, columnWidth * bellSpacing * 1.1);
    const guard = spacingPx * 1.4;
    const actualStemWidth = Math.max(0.42, columnWidth * stemWidth);
    const chains: ChainGeometry[] = [];

    for (let chainIndex = 0; chainIndex < chainCount; chainIndex++) {
      // Five unconditional draws per colony keep geometry deterministic even
      // when the final partial grid cell sits beyond an aspect-ratio crop.
      const phase = rand() * TWO_PI;
      const secondaryPhase = rand() * TWO_PI;
      const sway = columnWidth * (0.035 + rand() * 0.045);
      const frequency = 0.72 + rand() * 0.36;
      const offset = rand() * spacingPx;
      chains.push({
        baseX: offsetX + (chainIndex + 0.5) * columnWidth,
        phase,
        secondaryPhase,
        sway,
        frequency,
        offset,
      });
    }

    // Broad translucent sheaths make the colonial axes visible behind bells.
    for (const chain of chains) {
      traceStem(ctx, chain, logicalHeight, guard, offsetY);
      ctx.strokeStyle = withAlpha(stemColor, 0.18);
      ctx.lineWidth = actualStemWidth * 3.4;
      ctx.stroke();
    }

    for (let chainIndex = 0; chainIndex < chains.length; chainIndex++) {
      const chain = chains[chainIndex];
      const firstNode = offsetY - guard + chain.offset;
      const nodeCount = Math.ceil((logicalHeight + guard * 2) / spacingPx) + 1;

      for (let node = 0; node < nodeCount; node++) {
        const apexY = firstNode + node * spacingPx;
        if (apexY > offsetY + logicalHeight + guard) break;
        const side = (node + chainIndex) % 2 === 0 ? 1 : -1;
        const apexX = chainX(chain, apexY, logicalHeight, offsetY);
        const bellWidth = columnWidth * (0.27 + bellTaper * 0.31);
        const bellHeight = Math.min(spacingPx * 0.76, columnWidth * 0.72);
        const centerX = apexX + side * bellWidth * 0.2;
        const lipY = apexY + bellHeight;
        const apertureHalf = bellWidth * (0.27 + bellTaper * 0.2);
        const leftX = centerX - apertureHalf;
        const rightX = centerX + apertureHalf;
        const membrane = paletteAt(colorScheme, 2 + ((chainIndex + node) % 3));

        // The apex is exactly on the colonial stem. Curved sides widen into a
        // concave aperture, making a swimming bell rather than a free icon.
        ctx.beginPath();
        ctx.moveTo(apexX, apexY);
        ctx.bezierCurveTo(
          centerX + bellWidth * 0.42,
          apexY + bellHeight * 0.18,
          centerX + bellWidth * 0.52,
          apexY + bellHeight * 0.68,
          rightX,
          lipY,
        );
        ctx.quadraticCurveTo(centerX, lipY - bellHeight * 0.22, leftX, lipY);
        ctx.bezierCurveTo(
          centerX - bellWidth * 0.52,
          apexY + bellHeight * 0.68,
          centerX - bellWidth * 0.4,
          apexY + bellHeight * 0.2,
          apexX,
          apexY,
        );
        ctx.closePath();
        ctx.fillStyle = withAlpha(membrane, 0.32);
        ctx.fill();
        ctx.strokeStyle = withAlpha(rimColor, 0.9);
        ctx.lineWidth = Math.max(0.38, actualStemWidth * 0.72);
        ctx.stroke();

        // A radial canal continues from the shared axis into every bell.
        ctx.beginPath();
        ctx.moveTo(apexX, apexY);
        ctx.quadraticCurveTo(
          centerX + side * bellWidth * 0.05,
          apexY + bellHeight * 0.43,
          centerX,
          lipY - bellHeight * 0.14,
        );
        ctx.strokeStyle = withAlpha(canalColor, 0.82);
        ctx.lineWidth = Math.max(0.3, actualStemWidth * 0.55);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(leftX, lipY);
        ctx.quadraticCurveTo(centerX, lipY - bellHeight * 0.22, rightX, lipY);
        ctx.strokeStyle = withAlpha(apertureColor, 0.92);
        ctx.lineWidth = Math.max(0.34, actualStemWidth * 0.68);
        ctx.stroke();

        // A short connector makes attachment explicit beneath antialiasing.
        const connectorY = Math.min(lipY, apexY + bellHeight * 0.22);
        ctx.beginPath();
        ctx.moveTo(apexX, apexY - actualStemWidth * 0.5);
        ctx.lineTo(chainX(chain, connectorY, logicalHeight, offsetY), connectorY);
        ctx.strokeStyle = stemColor;
        ctx.lineWidth = actualStemWidth;
        ctx.stroke();
      }
    }

    // Repaint one unbroken core from beyond top edge to beyond bottom edge.
    // This guarantees colony continuity even where translucent bells overlap.
    for (const chain of chains) {
      traceStem(ctx, chain, logicalHeight, guard, offsetY);
      ctx.strokeStyle = withAlpha(stemColor, 0.94);
      ctx.lineWidth = actualStemWidth;
      ctx.stroke();
    }
  },
};
