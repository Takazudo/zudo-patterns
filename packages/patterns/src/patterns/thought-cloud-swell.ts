/**
 * thought-cloud-swell — scalloped thought clouds breathing (animated GLSL pattern)
 *
 * Fukidashi family, animated batch #6 (pgen#3232) — epic pgen#3226.
 *
 * A grid of scalloped thought clouds with OPEN (background) interiors so a photo
 * or caption shows through. Each cloud is a circle whose radius is rippled by
 * cos(N*angle) into puffy scallop lobes; the whole boundary breathes on a
 * host-resolved phase param (`swellPhase`): r *= 1 + amp*sin(phase). The shader
 * contains NO time math (default 0 ⇒ static output matching the CPU
 * u_modActive==0.0 branch).
 *
 * Byte-parity: the field is seed-INDEPENDENT and all CPU arithmetic runs through
 * Math.fround in the SAME order the .frag evaluates it (atan2/cos scallop +
 * swell), so the static fallback agrees with the GPU static branch.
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

const PATTERN_NAME = 'thought-cloud-swell';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cloud Spacing',
    min: 100,
    max: 380,
    step: 4,
    defaultValue: 210,
  },
  // Base cloud radius as a fraction of the half-cell.
  {
    type: 'slider',
    key: 'radius',
    label: 'Cloud Size',
    min: 0.35,
    max: 0.85,
    step: 0.01,
    defaultValue: 0.62,
  },
  // Number of scallop lobes around the cloud.
  {
    type: 'slider',
    key: 'lobes',
    label: 'Scallop Count',
    min: 5,
    max: 14,
    step: 1,
    defaultValue: 9,
  },
  // Scallop depth as a fraction of the base radius.
  {
    type: 'slider',
    key: 'lobeDepth',
    label: 'Scallop Depth',
    min: 0.04,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.1,
  },
  // Outline thickness in pixels.
  {
    type: 'slider',
    key: 'stroke',
    label: 'Outline Weight',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // Swell amplitude (fraction of radius swing).
  {
    type: 'slider',
    key: 'amp',
    label: 'Swell Amount',
    min: 0.02,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.08,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Swell phase in radians. Host pre-resolves modulation here. Default MUST be 0.
  {
    type: 'slider',
    key: 'swellPhase',
    label: 'Swell Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps swellPhase over one full 2π cycle per 4s loop. The
 * integer rate returns the LFO to its start value at the loop boundary so the
 * swell is seamless (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  swellPhase: {
    paramKey: 'swellPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the open interior/background, 1..7 ink.
export const thoughtCloudSwell: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Thought Cloud Swell',
  description:
    'A grid of scalloped thought clouds with open interiors, gently swelling and contracting as if breathing in a daydream.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one atan2 + cos scallop + a hard threshold per pixel, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./thought-cloud-swell.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const radius = getParam(options, paramDefs, 'radius');
      const lobes = getParam(options, paramDefs, 'lobes');
      const lobeDepth = getParam(options, paramDefs, 'lobeDepth');
      const stroke = getParam(options, paramDefs, 'stroke');
      const amp = getParam(options, paramDefs, 'amp');
      const swellPhase = getParam(options, paramDefs, 'swellPhase');

      // Same fold order as generate(): cell shrinks as granularity grows.
      const cell = Math.fround(cellSize / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cell,
        u_radius: radius,
        u_lobes: lobes,
        u_lobeDepth: lobeDepth,
        u_stroke: stroke,
        u_amp: amp,
        u_swellPhase: swellPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    // Granularity — lint (zoom-must-be-honoured) scans this body for it.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const radius = getParam(options, paramDefs, 'radius');
    const lobes = getParam(options, paramDefs, 'lobes');
    const lobeDepth = getParam(options, paramDefs, 'lobeDepth');
    const stroke = getParam(options, paramDefs, 'stroke');
    const amp = getParam(options, paramDefs, 'amp');
    const swellPhase = getParam(options, paramDefs, 'swellPhase');

    const cell = fr(cellSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const half = fr(cell * 0.5);
    const swell = fr(1.0 + fr(amp * fr(Math.sin(swellPhase))));
    const baseR = fr(radius * half);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const fyc = fr(y);
      for (let x = 0; x < width; x++) {
        const fxc = fr(x);

        const cellIdX = Math.floor(fr(fxc / cell));
        const cellIdY = Math.floor(fr(fyc / cell));
        const inX = fr(fxc - fr(cellIdX * cell));
        const inY = fr(fyc - fr(cellIdY * cell));

        const px = fr(inX - half);
        const py = fr(inY - half);
        const dist = fr(Math.sqrt(fr(fr(px * px) + fr(py * py))));
        const ang = fr(Math.atan2(py, px));

        // Scalloped boundary radius, then swell (mirrors the .frag order).
        const scallop = fr(1.0 + fr(lobeDepth * fr(Math.cos(fr(lobes * ang)))));
        const boundary = fr(fr(baseR * scallop) * swell);

        // Per-cell ink color (seed-free, mirrors the shader bucketing).
        const h = fr(Math.abs(fr(fr(cellIdX * 0.33) + fr(cellIdY * 0.52))));
        let idx = (Math.floor(fr(h * 7)) % 7) + 1;
        if (idx < 1) idx = 1;
        if (idx > PALETTE_SIZE - 1) idx = PALETTE_SIZE - 1;
        const [inkR, inkG, inkB] = colors[idx];

        const ringDist = Math.abs(fr(dist - boundary));

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (ringDist < stroke) {
          r = inkR;
          g = inkG;
          b = inkB;
        }

        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
