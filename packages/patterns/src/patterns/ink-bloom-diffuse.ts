import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // How many ink drops bloom into the water (before granularity). More = busier,
  // more overlapping blooms.
  {
    type: 'slider',
    key: 'blooms',
    label: 'Bloom Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  // Strength of the fbm domain warp applied to each bloom radius — low = round
  // drops, high = ragged, feathered diffusion fingers.
  {
    type: 'slider',
    key: 'feather',
    label: 'Feather',
    min: 0,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.8,
  },
  // Softness of the radial falloff — higher spreads the glow halo further out
  // into the surrounding water.
  {
    type: 'slider',
    key: 'spread',
    label: 'Halo Spread',
    min: 0.6,
    max: 3,
    step: 0.05,
    defaultValue: 1.5,
  },
  // B-type granularity — folds into the bloom radius so higher = larger blots.
  granularityParam(),
];

/**
 * Ink Bloom Diffuse — drops of luminous ink blooming and diffusing into water.
 *
 * Several bloom centers are scattered across the canvas; each is an additive
 * radial falloff whose edge is domain-warped by fbm so the ink feathers into
 * ragged diffusion fingers rather than clean circles. Per-pixel densities are
 * accumulated and mapped through the shuffled fg palette over a dark water bg,
 * brighter (lighter palette ramp) toward each bloom's core. Sampled on a coarse
 * cell grid bounded by width*height.
 */
// scheme-mode: cyclic — additive fg ramp blooms over dark water bg
export const inkBloomDiffuse: PatternGenerator = {
  name: 'ink-bloom-diffuse',
  schemeMode: 'cyclic',
  displayName: 'Ink Bloom Diffuse',
  description: 'Drops of glowing ink blooming into water, feathering outward through fbm-warped diffusion fingers with soft luminous halos',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const blooms = getParam(options, paramDefs, 'blooms');
    const feather = getParam(options, paramDefs, 'feather');
    const spread = getParam(options, paramDefs, 'spread');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const baseRadius = (minDim * 0.28 * spread) / granularity;

    // Scatter bloom centers. Fixed MAX so the rand() stream stays stable as the
    // `blooms` slider changes; only the first `blooms` are actually drawn.
    const MAX_BLOOMS = 14;
    type Bloom = { x: number; y: number; r: number; ci: number };
    const allBlooms: Bloom[] = [];
    for (let i = 0; i < MAX_BLOOMS; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = baseRadius * (0.5 + rand() * 0.8);
      const ci = Math.floor(rand() * fgColors.length);
      allBlooms.push({ x, y, r, ci });
    }
    const active = allBlooms.slice(0, blooms);

    const noise = createNoise2D(rand);
    const fgRgb = fgColors.map((c) => hexToRgb(c));
    const bgRgb = hexToRgb(bg);
    const rampLen = fgRgb.length;
    const warpFreq = 3.5 / minDim;

    const sample = Math.max(2, Math.round(minDim / 240));
    const sCols = Math.ceil(width / sample) + 1;
    const sRows = Math.ceil(height / sample) + 1;

    for (let sr = 0; sr < sRows; sr++) {
      const py = sr * sample;
      for (let sc = 0; sc < sCols; sc++) {
        const px = sc * sample;
        // fbm domain warp — shared across blooms at this pixel.
        const warp = fbm(noise, px * warpFreq, py * warpFreq, 4) * feather;

        let density = 0;
        let colorAccum = 0;
        for (let i = 0; i < active.length; i++) {
          const bl = active[i];
          const dx = px - bl.x;
          const dy = py - bl.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          // Warp the effective radius so the edge feathers irregularly.
          const effR = bl.r * (1 + warp);
          if (dist > effR) continue;
          const f = 1 - dist / effR;
          const contrib = f * f; // soft radial falloff toward the core
          density += contrib;
          colorAccum += contrib * bl.ci;
        }

        let r: number;
        let g: number;
        let b: number;
        if (density <= 0) {
          r = bgRgb[0];
          g = bgRgb[1];
          b = bgRgb[2];
        } else {
          // Pick a palette color from the density-weighted average index, and
          // ramp toward it as density rises (brighter at bloom cores).
          const avgIdx = colorAccum / density;
          const ft = (((avgIdx % rampLen) + rampLen) % rampLen);
          const i0 = Math.floor(ft) % rampLen;
          const i1 = (i0 + 1) % rampLen;
          const ff = ft - Math.floor(ft);
          const ca = fgRgb[i0];
          const cb = fgRgb[i1];
          const cr = ca[0] + (cb[0] - ca[0]) * ff;
          const cg = ca[1] + (cb[1] - ca[1]) * ff;
          const cbb = ca[2] + (cb[2] - ca[2]) * ff;
          const d = Math.min(1, density);
          r = bgRgb[0] + (cr - bgRgb[0]) * d;
          g = bgRgb[1] + (cg - bgRgb[1]) * d;
          b = bgRgb[2] + (cbb - bgRgb[2]) * d;
        }
        ctx.fillStyle = `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
        ctx.fillRect(px, py, sample + 1, sample + 1);
      }
    }
  },
};
