import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.002, max: 0.018, step: 0.001, defaultValue: 0.006 },
  { key: 'elevationBands', label: 'Elevation Bands', type: 'slider', min: 3, max: 12, step: 1, defaultValue: 7 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 5 },
  { key: 'colorOffset', label: 'Color Offset', type: 'select', options: Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) })), defaultValue: 0, advanced: true },
];

/**
 * Elevation Tint Bands — hypsometric tinting: the fbm height field is quantized
 * into solid elevation bands, each a distinct palette tint (low→high), like the
 * graded color steps on a physical relief atlas. No contour lines, just fills.
 */
// scheme-mode: indexed — each elevation band maps to a fixed palette slot
export const elevationTintBands: PatternGenerator = {
  name: 'elevation-tint-bands',
  displayName: 'Elevation Tint Bands',
  description: 'Hypsometric elevation bands as graded solid color tints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternColors(options);

    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const bands = Math.max(2, Math.round(getParam(options, paramDefs, 'elevationBands')));
    const octaves = getParam(options, paramDefs, 'octaves');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const parsed = fgColors.map((c) => hexToRgb(c));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves);
        // Broad elevation trend (low→high across the canvas) so the height field
        // always spans multiple bands even on a tiny 64×64 tile; fbm adds the
        // local relief on top. Without this the noise can collapse to one band.
        const ramp = (x / width + y / height) * 0.5;
        const norm = ((v + 1) / 2) * 0.5 + ramp * 0.5; // 0..1
        const band = Math.min(bands - 1, Math.floor(norm * bands));
        const [r, g, b] = parsed[wrapIndex(band + colorOffset, parsed.length)];
        const idx = (y * width + x) * 4;
        data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
