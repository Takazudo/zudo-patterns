/**
 * spirograph-trace-on.ts — hypotrochoid radial banding, traced on (animated twin).
 *
 * Curves & Spirographs family, batch basic-164 (epic pgen#2957, sub pgen#2975).
 *
 * Each pixel maps to polar coords about the canvas center. A hypotrochoid radius
 * profile rho(angle) is evaluated and the signed gap (rm - rho) is banded into
 * palette buckets via floor(). The motion param `tracePhase` advances the angle
 * fed to the radius profile, so the spirograph appears to draw itself on across
 * the loop. The .frag contains NO time math — `tracePhase` is host-resolved.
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

const PATTERN_NAME = 'spirograph-trace-on';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host runs resolveModulatedParams BEFORE generate/buildUniforms.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'tracePhase',
    label: 'Trace Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, not modulatable).
  {
    type: 'slider',
    key: 'lobes',
    label: 'Lobes',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'depth',
    label: 'Lobe Depth',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'bandScale',
    label: 'Band Density',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  tracePhase: {
    paramKey: 'tracePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — radial bands cycle through palette[0..7]
export const spirographTraceOn: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Spirograph Trace-On',
  description: 'Hypotrochoid radial banding that traces itself on around the center over the loop',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./spirograph-trace-on.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const tracePhase = getParam(options, paramDefs, 'tracePhase');
      const lobes = getParam(options, paramDefs, 'lobes');
      const depth = getParam(options, paramDefs, 'depth');
      const bandScale = getParam(options, paramDefs, 'bandScale');
      return {
        u_tracePhase: tracePhase,
        u_lobes: lobes,
        u_depth: depth,
        u_bandScale: Math.fround(bandScale * granularity),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const tracePhase = getParam(options, paramDefs, 'tracePhase');
    const lobes = getParam(options, paramDefs, 'lobes');
    const depth = getParam(options, paramDefs, 'depth');
    const bandScale = Math.fround(getParam(options, paramDefs, 'bandScale') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const rm = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Hypotrochoid radius profile evaluated at the traced angle.
        const rho = Math.fround(0.32 + depth * Math.cos(lobes * (angle + tracePhase)));
        const gap = Math.fround(rm - rho);

        const band = Math.fround(gap * bandScale);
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
