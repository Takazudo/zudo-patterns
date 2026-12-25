/**
 * comic-balloon-pop-grid — grid of balloons popping in a traveling wave.
 *
 * Fukidashi family, animated pop/bounce batch #7 / pgen#3233 (epic pgen#3226).
 *
 * A square grid of round outlined comic balloons with OPEN interiors (only the
 * outline ring is painted). A pop wave travels outward from the grid origin:
 * each balloon's pop scale is a cosine of (popPhase − distance·freq), so
 * concentric rings of balloons swell and shrink in sequence.
 *
 * Motion comes entirely from the host-resolved `popPhase` param — the shader
 * and generate() contain NO time math. At popPhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch. Every CPU
 * intermediate is run through Math.fround in the shader's evaluation order, and
 * hash21 comes from the shared _gpu-parity-hash module, so the static fallback
 * byte-matches the GPU static branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'comic-balloon-pop-grid';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Base balloon cell size in pixels (before granularity fold).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Balloon Size',
    min: 50,
    max: 220,
    step: 10,
    defaultValue: 110,
  },
  // Balloon radius as a fraction of the cell half-size.
  {
    type: 'slider',
    key: 'radius',
    label: 'Balloon Radius',
    min: 0.3,
    max: 0.75,
    step: 0.01,
    defaultValue: 0.52,
  },
  // Outline ring half-thickness as a fraction of the radius.
  {
    type: 'slider',
    key: 'outline',
    label: 'Outline Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
  },
  // Spatial frequency of the traveling pop wave across cells.
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Spacing',
    min: 0.2,
    max: 2.0,
    step: 0.05,
    defaultValue: 0.8,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Pop phase in radians. Host pre-resolves modulation into this value. The
  // shader contains NO time math. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'popPhase',
    label: 'Pop Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps popPhase over one full 2π cycle per 4s loop. The
 * integer rate guarantees a seamless loop; depth 2π = one complete pop wave
 * pass per loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  popPhase: {
    paramKey: 'popPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the open background, palette[1..7] ink.
export const comicBalloonPopGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Comic Balloon Pop Grid',
  description:
    'A grid of round outlined comic balloons that pop in a ripple traveling outward from the corner — empty interiors leave room for a photo or caption behind each balloon.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel arithmetic, one hash call, no loops / fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./comic-balloon-pop-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Higher granularity → smaller cells (more balloons).
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const radius = getParam(options, paramDefs, 'radius');
      const outline = getParam(options, paramDefs, 'outline');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      const popPhase = getParam(options, paramDefs, 'popPhase');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cellSize / granularity, // granularity folded here
        u_radius: radius,
        u_outline: outline,
        u_waveFreq: waveFreq,
        u_popPhase: popPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    // Granularity — lint scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = fr(getParam(options, paramDefs, 'cellSize') / granularity);
    const radius = fr(getParam(options, paramDefs, 'radius'));
    const outline = fr(getParam(options, paramDefs, 'outline'));
    const waveFreq = fr(getParam(options, paramDefs, 'waveFreq'));

    // Motion param: read straight from params (default 0). At popPhase=0 this is
    // the static frame matching the GPU u_modActive==0.0 branch.
    const popPhase = fr(getParam(options, paramDefs, 'popPhase'));

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const inner = fr(1.0 - outline);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const gx = fr(x / cell);
        const gy = fr(y / cell);
        const cellIdX = Math.floor(gx);
        const cellIdY = Math.floor(gy);
        const localX = fr(fr(fr(gx - Math.floor(gx)) * 2.0) - 1.0);
        const localY = fr(fr(fr(gy - Math.floor(gy)) * 2.0) - 1.0);

        // Traveling wave outward from the grid origin (same formula as shader).
        const dist = fr(
          Math.sqrt(fr(fr(cellIdX * cellIdX) + fr(cellIdY * cellIdY))),
        );
        const wave = fr(Math.cos(fr(popPhase - fr(dist * waveFreq))));
        const env = fr(0.5 + fr(0.5 * wave));
        const scale = fr(0.3 + fr(0.7 * env));

        // Circular balloon SDF, scaled by the pop envelope.
        const len = fr(Math.sqrt(fr(fr(localX * localX) + fr(localY * localY))));
        const radial = fr(len / fr(radius * scale));

        const cellHash = hash21(cellIdX, cellIdY);
        let colIdx = Math.floor(fr(cellHash * 7)) + 1;
        if (colIdx < 1) colIdx = 1;
        if (colIdx > paletteSize - 1) colIdx = paletteSize - 1;
        const [ir, ig, ib] = colors[colIdx];

        const onRing = radial <= 1.0 && radial >= inner;

        const idx = (y * width + x) * 4;
        if (onRing) {
          data[idx] = ir;
          data[idx + 1] = ig;
          data[idx + 2] = ib;
        } else {
          data[idx] = br0;
          data[idx + 1] = bg0;
          data[idx + 2] = bb0;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
