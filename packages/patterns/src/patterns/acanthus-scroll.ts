import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'lobeCount',
    label: 'Lobe Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'strokeWeight',
    label: 'Stroke Weight',
    min: 0.02,
    max: 0.1,
    step: 0.01,
    defaultValue: 0.045,
    advanced: true,
  },
];

// scheme-mode: semantic
export const acanthusScroll: PatternGenerator = {
  name: 'acanthus-scroll',
  displayName: 'Acanthus Scroll Band',
  description:
    'Corinthian acanthus leaves unfurling along a rolling vine scroll, deeply lobed foliage curling back on itself in the carved ornament of a classical capital.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const lobeCount = Math.round(getParam(options, paramDefs, 'lobeCount'));
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');

    // Scroll period: one full curl wave
    const period = Math.max(20, (Math.max(width, height) / 3.5) / granularity);
    const amplitude = period * 0.3;

    const rows = Math.ceil(height / period) + 4;
    const { ox: _ox, oy } = centeredGridOrigin(width, height, period);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    // Draw one acanthus leaf cluster at a given point along the vine
    const drawAcanthusLeaf = (
      cx: number,
      cy: number,
      angle: number,
      size: number,
      colorBase: number,
    ): void => {
      const lobes = lobeCount;
      const vineColor = pick(colorBase);
      const leafColor = pick(colorBase + 1);
      const tipColor = pick(colorBase + 2);

      ctx.strokeStyle = leafColor;
      ctx.lineWidth = Math.max(1, size * strokeWeight);

      // Main leaf spine
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(
        cx + Math.cos(angle) * size * 0.5,
        cy + Math.sin(angle) * size * 0.5,
        cx + Math.cos(angle) * size,
        cy + Math.sin(angle) * size,
      );
      ctx.strokeStyle = vineColor;
      ctx.stroke();

      // Deeply lobed side fronds on each side
      for (let l = 0; l < lobes; l++) {
        const t = (l + 0.5) / lobes;
        const spineX = cx + Math.cos(angle) * size * t;
        const spineY = cy + Math.sin(angle) * size * t;
        const lobeLen = size * (0.35 - t * 0.15);

        for (const side of [-1, 1]) {
          const perpAngle = angle + side * Math.PI / 2;
          const curlAngle = perpAngle + side * 0.4;

          ctx.strokeStyle = l % 2 === 0 ? leafColor : tipColor;
          ctx.lineWidth = Math.max(1, size * strokeWeight * (1 - t * 0.4));

          ctx.beginPath();
          ctx.moveTo(spineX, spineY);
          ctx.quadraticCurveTo(
            spineX + Math.cos(perpAngle) * lobeLen * 0.6,
            spineY + Math.sin(perpAngle) * lobeLen * 0.6,
            spineX + Math.cos(curlAngle) * lobeLen,
            spineY + Math.sin(curlAngle) * lobeLen,
          );
          ctx.stroke();

          // Curling lobe tip
          ctx.beginPath();
          ctx.arc(
            spineX + Math.cos(curlAngle) * lobeLen,
            spineY + Math.sin(curlAngle) * lobeLen,
            Math.max(1, lobeLen * 0.12),
            0,
            Math.PI * 2,
          );
          ctx.fillStyle = leafColor;
          ctx.fill();
        }
      }
    };

    // Draw rolling vine spine across each row band
    for (let row = -2; row < rows; row++) {
      const baseY = row * period + period / 2 + oy;
      const rowColorBase = Math.floor(rand() * fgColors.length);
      const vineColor = pick(rowColorBase);

      // Rolling vine using sine wave
      const steps = Math.ceil(width / 8) + 8;
      const stepX = (width + period * 2) / steps;

      ctx.strokeStyle = vineColor;
      ctx.lineWidth = Math.max(1.5, period * strokeWeight * 0.7);

      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const x = -period + i * stepX;
        const y = baseY + Math.sin((x / period) * Math.PI * 2) * amplitude;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Acanthus leaf clusters at each scroll curl peak
      const curlCount = Math.ceil(width / period) + 3;
      for (let c = -2; c < curlCount; c++) {
        // Peak (top) position
        const peakX = c * period + period / 4;
        const peakY = baseY - amplitude;
        const troughX = c * period + period * 0.75;
        const troughY = baseY + amplitude;

        const leafSize = Math.max(8, period * 0.38);
        const colorBase = rowColorBase + c;

        // Upward-curling leaf at peak
        if (peakX > -period * 2 && peakX < width + period * 2) {
          drawAcanthusLeaf(peakX, peakY + leafSize * 0.2, -Math.PI / 2, leafSize, colorBase);
        }

        // Downward-curling leaf at trough
        if (troughX > -period * 2 && troughX < width + period * 2) {
          drawAcanthusLeaf(troughX, troughY - leafSize * 0.2, Math.PI / 2, leafSize, colorBase + 2);
        }
      }
    }
  },
};
