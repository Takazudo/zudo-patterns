import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor, shuffleArray, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'intensity',
    label: 'Intensity',
    type: 'slider',
    min: 0.3,
    max: 2.5,
    step: 0.1,
    defaultValue: 1.1,
  },
  {
    key: 'glow',
    label: 'Glow',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam({ label: 'Scale' }),
  // De Jong attractor coefficients — the four scalars fully determine the
  // attractor's shape. rng-scalar: drawn once per seed, now exposed as sliders.
  {
    key: 'coeffA',
    label: 'Coeff A',
    type: 'slider',
    min: -3,
    max: 3,
    step: 0.05,
    defaultValue: 1.4,
    advanced: true,
  },
  {
    key: 'coeffB',
    label: 'Coeff B',
    type: 'slider',
    min: -3,
    max: 3,
    step: 0.05,
    defaultValue: -2.3,
    advanced: true,
  },
  {
    key: 'coeffC',
    label: 'Coeff C',
    type: 'slider',
    min: -3,
    max: 3,
    step: 0.05,
    defaultValue: 2.4,
    advanced: true,
  },
  {
    key: 'coeffD',
    label: 'Coeff D',
    type: 'slider',
    min: -3,
    max: 3,
    step: 0.05,
    defaultValue: -2.1,
    advanced: true,
  },
  // Iteration density multiplier — hardcoded-const: 12. Exposed to trade quality for speed.
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 2,
    max: 30,
    step: 1,
    defaultValue: 12,
    advanced: true,
  },
];

/**
 * Peter de Jong attractor: iterate
 *   x' = sin(a*y) - cos(b*x)
 *   y' = sin(c*x) - cos(d*y)
 * accumulating hit counts into a density buffer, then tone-map density to a
 * smooth gradient through the foreground pool. Iteration count is bound to
 * canvas AREA so the 64×64 sweep is fast.
 */
// scheme-mode: semantic — bg base; fg pool gradient driven by orbit density
export const deJongAttractor: PatternGenerator = {
  name: 'de-jong-attractor',
  displayName: 'De Jong Attractor',
  description: 'A gossamer web of looping threads from a chaotic orbit, glowing brighter where strands overlap and fading where they thin out — flowing, wing-like veils of color',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const intensity = getParam(options, paramDefs, 'intensity');
    const glow = getParam(options, paramDefs, 'glow');
    // Granularity = camera scale (former global zoom). >1 zooms into the centre.
    const scale = getParam(options, paramDefs, 'granularity');

    // De Jong coefficients — now exposed as sliders (seedRandomize: true).
    // randomizeDefaults() has already consumed rand() draws for each slider and
    // stored the resolved values in options.params. Read back via getParam.
    const a = getParam(options, paramDefs, 'coeffA');
    const b = getParam(options, paramDefs, 'coeffB');
    const c = getParam(options, paramDefs, 'coeffC');
    const d = getParam(options, paramDefs, 'coeffD');

    const densityBuf = new Float32Array(width * height);

    // AREA-bound pre-pass: width*height*density (density slider replaces const 12).
    const densityMult = getParam(options, paramDefs, 'density');
    const iterations = Math.floor(width * height * densityMult);

    // Orbit start point (negligible visual effect after burn-in). Consume rand()
    // unconditionally so the stream position is stable for any future additions.
    const x0 = rand() * 0.2 - 0.1;
    const y0 = rand() * 0.2 - 0.1;

    // Pass 1 — auto-fit: measure the orbit's real extent so the web fills the
    // frame for every seed instead of trusting a hardcoded ±2.2 range.
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    {
      let x = x0, y = y0;
      for (let i = 0; i < iterations; i++) {
        const nx = Math.sin(a * y) - Math.cos(b * x);
        const ny = Math.sin(c * x) - Math.cos(d * y);
        x = nx;
        y = ny;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    // Centre + half-span from the measured extent; granularity scales the
    // half-span (camera zoom on the fitted cloud). Fitting is independent of
    // granularity so the control stays live. Min-span guard avoids /≈0.
    const cxData = (minX + maxX) / 2;
    const cyData = (minY + maxY) / 2;
    const spanX = Math.max(maxX - minX, 1e-3);
    const spanY = Math.max(maxY - minY, 1e-3);
    const halfX = (spanX / 2) / scale;
    const halfY = (spanY / 2) / scale;

    // Pass 2 — bin the same orbit (same coeffs + start, zero rand()).
    {
      let x = x0, y = y0;
      for (let i = 0; i < iterations; i++) {
        const nx = Math.sin(a * y) - Math.cos(b * x);
        const ny = Math.sin(c * x) - Math.cos(d * y);
        x = nx;
        y = ny;
        const px = Math.floor(((x - cxData + halfX) / (2 * halfX)) * width);
        const py = Math.floor(((y - cyData + halfY) / (2 * halfY)) * height);
        if (px >= 0 && px < width && py >= 0 && py < height) {
          densityBuf[py * width + px] += 1;
        }
      }
    }

    let maxD = 0;
    for (let i = 0; i < densityBuf.length; i++) {
      if (densityBuf[i] > maxD) maxD = densityBuf[i];
    }
    if (maxD <= 0) maxD = 1;

    const img = ctx.getImageData(0, 0, width, height);
    const data = img.data;

    const palette = fgColors.length > 0 ? fgColors : [bg];

    const [bgR, bgG, bgB] = hexToRgb(bg);

    for (let p = 0; p < densityBuf.length; p++) {
      const dRaw = densityBuf[p];
      if (dRaw <= 0) continue;
      const norm = Math.min(1, (Math.log1p(dRaw) / Math.log1p(maxD)) * intensity);
      // Pick a color along the fg gradient by normalized density.
      const fIdx = Math.min(palette.length - 1, Math.floor(norm * palette.length));
      const fNext = Math.min(palette.length - 1, fIdx + 1);
      const localT = norm * palette.length - fIdx;
      const hex = lerpColor(palette[fIdx], palette[fNext], Math.max(0, Math.min(1, localT)));
      let [r, g, bl] = hexToRgb(hex);

      // Faint orbits blend toward bg for a glow falloff at low density.
      const mix = glow * (1 - norm);
      r = Math.round(r * (1 - mix) + bgR * mix);
      g = Math.round(g * (1 - mix) + bgG * mix);
      bl = Math.round(bl * (1 - mix) + bgB * mix);

      const off = p * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = bl;
      data[off + 3] = 255;
    }

    ctx.putImageData(img, 0, 0);

    // Stable extra rand() draw independent of branches above.
    shuffleArray(palette, rand);
  },
};
