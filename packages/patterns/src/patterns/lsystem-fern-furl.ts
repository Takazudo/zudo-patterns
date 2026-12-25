/**
 * lsystem-fern-furl.ts — self-similar fern frond field (animated GLSL pattern)
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Folds each pixel through a stack of Barnsley-fern affine transforms (the
 * dominant stem map of the classic L-system fern), accumulating a distance
 * metric that reads as a furling frond. The metric is band-bucketed into the
 * palette. A host-resolved `furlPhase` param scrolls the bands so the frond
 * appears to furl; the shader contains NO time math.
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

const PATTERN_NAME = 'lsystem-fern-furl';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host pre-resolves per frame; default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'furlPhase',
    label: 'Furl Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, not modulatable).
  {
    type: 'slider',
    key: 'iterations',
    label: 'Frond Iterations',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'furlGain',
    label: 'Furl Gain',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.5,
  },
  granularityParam(),
];

const FROND_BASE = 1.7;

/**
 * Sawtooth LFO at rate=1 ramps furlPhase across one full band per 4s loop,
 * producing a continuous furling motion. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  furlPhase: {
    paramKey: 'furlPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

/** One fern fold. Mirrors fernFold() in the .frag (Barnsley stem affine). */
function fernFold(px: number, py: number): [number, number] {
  const fr = Math.fround;
  const x = fr(Math.abs(px));
  const y = py;
  const nx = fr(fr(0.85 * x) + fr(0.04 * y));
  const ny = fr(fr(fr(-0.04 * x) + fr(0.85 * y)) - 0.4);
  return [nx, ny];
}

// scheme-mode: indexed — fern frond bands cycle through palette[0..7]
export const lsystemFernFurl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'L-System Fern Furl',
  description: 'Self-similar fern fronds furl as palette bands scroll — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.1, composite_4_p75_ms: 1.9 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./lsystem-fern-furl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const furlPhase = getParam(options, paramDefs, 'furlPhase');
      const iterations = getParam(options, paramDefs, 'iterations');
      const furlGain = getParam(options, paramDefs, 'furlGain');
      return {
        u_furlPhase: furlPhase,
        u_frondScale: Math.fround(FROND_BASE * granularity),
        u_iterations: iterations,
        u_furlGain: furlGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const frondScale = fr(FROND_BASE * granularity);
    const furlPhase = getParam(options, paramDefs, 'furlPhase');
    const iterations = Math.round(getParam(options, paramDefs, 'iterations'));
    const furlGain = getParam(options, paramDefs, 'furlGain');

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

        let qx = fr(px0 * frondScale);
        let qy = fr(py0 * frondScale);
        let metric = 0;
        for (let i = 0; i < iterations; i++) {
          [qx, qy] = fernFold(qx, qy);
          metric = fr(metric + fr(Math.sqrt(fr(fr(qx * qx) + fr(qy * qy)))));
        }

        const band = fr(fr(metric * furlGain) + furlPhase);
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
