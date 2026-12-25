import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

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
];

// scheme-mode: indexed
export const geodeBands: PatternGenerator = {
  name: 'geode-bands',
  displayName: 'Geode Banding',
  description: 'Concentric agate geode bands lining a hollow, wavy mineral layers crusting inward from the rind toward a centre of blocky crystal teeth.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const noise = createNoise2D(rand);

    const bandSpacing = Math.max(4, Math.round(18 / granularity));
    const cx = width / 2;
    const cy = height / 2;
    const maxRadius = Math.sqrt(cx * cx + cy * cy) + bandSpacing;

    // Draw bands from outside in using ImageData for pixel-level control
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Parse fgColors to RGB
    const fgRgbs: [number, number, number][] = fgColors.map((hex) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return [r, g, b];
    });

    const noiseScale = 0.04;
    const waveAmp = bandSpacing * 0.6;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const baseR = Math.sqrt(dx * dx + dy * dy);

        // Add noise-based waviness to the band boundary
        const angle = Math.atan2(dy, dx);
        const waveNoise = noise(Math.cos(angle) * noiseScale * baseR, Math.sin(angle) * noiseScale * baseR);
        const r = baseR + waveNoise * waveAmp;

        const bandIdx = Math.floor(r / bandSpacing);
        const colorIdx = ((bandIdx % fgRgbs.length) + fgRgbs.length) % fgRgbs.length;
        const [fr, fg, fb] = fgRgbs[colorIdx];

        // Crystal teeth at center: small jagged rectangular teeth
        const inCenter = r < bandSpacing * 1.5;
        let [pr, pg, pb] = inCenter ? fgRgbs[(colorIdx + 2) % fgRgbs.length] : [fr, fg, fb];
        if (inCenter) {
          // Jagged crystal terminations using grid-based teeth
          const tx = Math.floor((x - cx) / (bandSpacing * 0.6));
          const ty = Math.floor((y - cy) / (bandSpacing * 0.6));
          if ((tx + ty) % 2 === 0) {
            [pr, pg, pb] = fgRgbs[(colorIdx + 1) % fgRgbs.length];
          }
        }

        const idx = (y * width + x) * 4;
        data[idx] = pr;
        data[idx + 1] = pg;
        data[idx + 2] = pb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);

    // Draw band edges as subtle lines
    ctx.strokeStyle = fgColors[fgColors.length - 1];
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = 1;

    const steps = 120;
    const numBands = Math.ceil(maxRadius / bandSpacing) + 1;
    for (let b = 1; b < numBands; b++) {
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const angle = (s / steps) * Math.PI * 2;
        const baseR = b * bandSpacing;
        const waveNoise = noise(Math.cos(angle) * noiseScale * baseR, Math.sin(angle) * noiseScale * baseR);
        const r = baseR + waveNoise * waveAmp;
        const px = cx + Math.cos(angle) * r;
        const py = cy + Math.sin(angle) * r;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }

    ctx.globalAlpha = 1;
  },
};
