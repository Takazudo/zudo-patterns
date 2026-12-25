import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'modeN',
    label: 'Mode N',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'modeM',
    label: 'Mode M',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'lineThickness',
    label: 'Line Thickness',
    min: 0.01,
    max: 0.15,
    step: 0.005,
    defaultValue: 0.05,
  },
  // B-type granularity slider — scales mode numbers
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

// scheme-mode: minimal-2
export const chladniPlate: PatternGenerator = {
  name: 'chladni-plate',
  displayName: 'Chladni Plate Figures',
  description: 'Nodal lines of a vibrating square plate, sand-gathering curves where a standing-wave mode falls to zero, drawing the eerie symmetric figures of Chladni acoustics.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseN = getParam(options, paramDefs, 'modeN');
    const baseM = getParam(options, paramDefs, 'modeM');
    // Scale mode numbers by granularity so more granularity = higher mode = finer figures
    let n = Math.max(1, Math.round(baseN * granularity));
    let m = Math.max(1, Math.round(baseM * granularity));
    // Ensure n ≠ m — if equal, the Chladni mode sum is identically zero everywhere
    // (antisymmetric formula vanishes), which would produce a blank canvas.
    if (n === m) m = m < 8 ? m + 1 : m - 1;
    const lineThickness = getParam(options, paramDefs, 'lineThickness');

    const fgColor = fgColors[0];
    const [fr, fg, fb] = hexToRgb(fgColor);
    const [br, bg2, bb] = hexToRgb(bg);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Chladni mode: cos(n*pi*x)*cos(m*pi*y) - cos(m*pi*x)*cos(n*pi*y)
    // Render sign of the field as two-tone; nodal lines (|v| near 0) get fg color.
    // This guarantees two-tone output even at 64×64.
    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        // Normalize to [0, 1]
        const x = px / width;
        const y = py / height;
        const v = Math.cos(n * Math.PI * x) * Math.cos(m * Math.PI * y)
                - Math.cos(m * Math.PI * x) * Math.cos(n * Math.PI * y);

        // Nodal lines (|v| ≈ 0) drawn in fg; positive amplitude in fg, negative in bg.
        // Two-tone: v > lineThickness → fg, otherwise bg; this always splits the canvas.
        const isNodal = Math.abs(v) < lineThickness;
        const bright = isNodal || v > 0;

        const idx = (py * width + px) * 4;
        if (bright) {
          data[idx] = fr;
          data[idx + 1] = fg;
          data[idx + 2] = fb;
        } else {
          data[idx] = br;
          data[idx + 1] = bg2;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
