/**
 * fractal-branch-glint.ts — recursively branching limb field (animated GLSL pattern)
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Folds each pixel through a stack of mirror+rotate+contract operations (the
 * self-similar branching that generates a fractal canopy), accumulating a
 * distance metric that reads as glinting limbs. The metric is band-bucketed into
 * the palette. A host-resolved `glintPhase` param scrolls the bands so the limbs
 * appear to glint; the shader contains NO time math.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'fractal-branch-glint';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host pre-resolves per frame; default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'glintPhase',
    label: 'Glint Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, not modulatable).
  {
    type: 'slider',
    key: 'levels',
    label: 'Branch Levels',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'glintGain',
    label: 'Glint Gain',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.6,
  },
  granularityParam(),
];

const BRANCH_BASE = 1.5;

/**
 * Sawtooth LFO at rate=1 ramps glintPhase across one full band per 4s loop,
 * producing a continuous glint march. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  glintPhase: {
    paramKey: 'glintPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

const FBG_C = 0.8485158; // cos(~32°) — canopy branch angle
const FBG_S = 0.5291695; // sin(~32°)

/** One branching fold. Mirrors branchFold() in the .frag. */
function branchFold(px: number, py: number): [number, number] {
  const fr = Math.fround;
  const x = fr(Math.abs(px));
  const y = py;
  const rx = fr(fr(x * FBG_C) - fr(y * FBG_S));
  const ry = fr(fr(x * FBG_S) + fr(y * FBG_C));
  return [fr(fr(rx * 1.4) - 0.0), fr(fr(ry * 1.4) - 0.6)];
}

// scheme-mode: indexed — fractal branch bands cycle through palette[0..7]
export const fractalBranchGlint: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Fractal Branch Glint',
  description: 'Recursive branching limbs glint as palette bands march — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./fractal-branch-glint.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const glintPhase = getParam(options, paramDefs, 'glintPhase');
      const levels = getParam(options, paramDefs, 'levels');
      const glintGain = getParam(options, paramDefs, 'glintGain');
      return {
        u_glintPhase: glintPhase,
        u_branchScale: Math.fround(BRANCH_BASE * granularity),
        u_levels: levels,
        u_glintGain: glintGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const branchScale = fr(BRANCH_BASE * granularity);
    const glintPhase = getParam(options, paramDefs, 'glintPhase');
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const glintGain = getParam(options, paramDefs, 'glintGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py0 = fr(fr(y - fr(height / 2)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px0 = fr(fr(x - fr(width / 2)) / shortEdge);

        let qx = fr(px0 * branchScale);
        let qy = fr(py0 * branchScale);
        let metric = 0;
        for (let i = 0; i < levels; i++) {
          [qx, qy] = branchFold(qx, qy);
          metric = fr(metric + fr(Math.sqrt(fr(fr(qx * qx) + fr(qy * qy)))));
        }

        const band = fr(fr(metric * glintGain) + glintPhase);
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
