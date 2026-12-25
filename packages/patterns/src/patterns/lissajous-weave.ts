import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'lissajous-weave';

const paramDefs: ParamDef[] = [
  // ribbons is a count of layered Lissajous figures — re-seeds the woven
  // layout. Key lacks a structural substring so the heuristic says 'stepped';
  // override to 'structural' (count semantics, treat coarsely).
  { type: 'slider', key: 'ribbons', label: 'Ribbons', min: 2, max: 6, step: 1, defaultValue: 4, modulationProfile: 'structural' },
  { type: 'slider', key: 'maxRatio', label: 'Max Frequency', min: 3, max: 9, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 3, step: 0.1, defaultValue: 1.6 },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // weavePhase: a global phase offset δ added to every curve's static base
  // offset. The host (use-gpu-canvas) runs resolveModulatedParams BEFORE
  // calling buildUniforms/generate(), so this already holds the per-frame
  // value when rendering. The shader contains NO time math — it reads
  // u_weavePhase directly. Default MUST be 0 (neutral = static output).
  { type: 'slider', key: 'weavePhase', label: 'Weave Phase', min: -6.2832, max: 6.2832, step: 0.01, defaultValue: 0 },
  // Pattern Granularity Refactor (pgen#2109, B-geo M1): replaces the former global
  // options.zoom. Scale > 1 → the ribbons grow past the frame; < 1 → shrink.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  granularityParam({ label: 'Scale' }),
  // Exposed hidden constants (pgen#2459):
  // Amplitude margin: ribbons span amplitude * frame. Default 0.92 preserves current look.
  // hardcoded-const → seedRandomize:false so default always uses 0.92 (preserves look at any seed).
  { type: 'slider', key: 'amplitude', label: 'Amplitude Margin', min: 0.5, max: 1.2, step: 0.02, defaultValue: 0.92, advanced: true },
  // Ribbon alpha: the opacity applied uniformly to all ribbons. seedRandomize:true for per-seed variety.
  { type: 'slider', key: 'ribbonAlpha', label: 'Ribbon Opacity', min: 0.45, max: 0.8, step: 0.02, defaultValue: 0.625, advanced: true },
];

/**
 * Default modulation preset driving the weave motion — ~4s seamless loop.
 *
 * A sine LFO at rate=1 sweeps weavePhase over one full 2π cycle per loop
 * period, animating the per-curve phase offset δ so the overlapping Lissajous
 * curves weave and breathe. `rate: 1` (integer) guarantees the LFO returns to
 * its start value at the loop boundary, satisfying `loopable: true`.
 */
const defaultModulations: Record<string, ParamModulation> = {
  weavePhase: {
    paramKey: 'weavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full δ cycle per loop
  },
};

const RATIO_PAIRS: Array<[number, number]> = [
  [1, 2], [2, 3], [3, 4], [3, 2], [4, 3], [5, 4], [3, 5], [4, 5], [5, 6], [2, 1], [1, 3], [5, 3],
];

export interface LissajousRibbonGeometry {
  readonly ratio: readonly [number, number];
  readonly basePhase: number;
}

/**
 * Resolve the curve identity without consuming the render PRNG.
 *
 * GPU `buildUniforms()` deliberately receives `rand: () => 0`, so the old
 * CPU PRNG / shader hash split could never select the same curves. This small
 * integer rule is mirrored literally in the shader: step thirteen is coprime
 * to every reachable pool size (5, 7, 11, or 12), while the irrational phase
 * step prevents multiple ribbons from collapsing onto the same trace.
 */
export function resolveLissajousRibbonGeometry(
  maxRatio: number,
  ribbons: number,
  ribbonIndex: number,
): LissajousRibbonGeometry {
  const roundedMaxRatio = Math.round(maxRatio);
  const roundedRibbons = Math.round(ribbons);
  const usable = RATIO_PAIRS.filter(([a, b]) => a <= roundedMaxRatio && b <= roundedMaxRatio);
  const pool = usable.length >= 2 ? usable : RATIO_PAIRS;
  const pairIndex = (ribbonIndex * 13 + roundedMaxRatio + roundedRibbons) % pool.length;
  const phaseTurns = (
    (ribbonIndex + 1) * 0.61803398875
    + roundedMaxRatio * 0.137
    + roundedRibbons * 0.071
  ) % 1;
  return {
    ratio: pool[pairIndex]!,
    basePhase: phaseTurns * Math.PI * 2,
  };
}

/**
 * Lissajous weave: several layered Lissajous figures
 *   x = sin(a·t + δ),  y = sin(b·t)
 * for distinct small integer ratio pairs (a:b), each filling the frame as a
 * translucent ribbon. The overlapping integer-ratio curves interlace into a
 * woven lattice — pure curve geometry, distinct from the interference-based
 * `moire`. Animated via the modulatable `weavePhase` (δ) so the curves weave
 * and breathe; GPU-accelerated via lissajous-weave.frag with a CPU fallback.
 */
// scheme-mode: cyclic — each integer-ratio ribbon from fg pool
export const lissajousWeave: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Lissajous Weave',
  description: 'Smooth looping ribbons that cross and overlap into an airy woven lattice of curves',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel inner loop sampling the curve (CURVE_STEPS) for
  // each of up to MAX_RIBBONS curves — moderate ALU, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./lissajous-weave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // IMPORTANT: do NOT call randomizeDefaults() here — the dispatcher passes
      // rand:()=>0 which would land every slider at its min. Use getParam().
      const ribbons = getParam(options, paramDefs, 'ribbons');
      const maxRatio = getParam(options, paramDefs, 'maxRatio');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      // Granularity (scale) — read and fold (lint checks for the key here).
      const granularity = getParam(options, paramDefs, 'granularity');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const ribbonAlpha = getParam(options, paramDefs, 'ribbonAlpha');
      // Motion param: host already resolved per-frame value. No time math.
      const weavePhase = getParam(options, paramDefs, 'weavePhase');

      // Uniform list — keep in same order as 'uniform float …' in .frag.
      return {
        u_ribbons: ribbons,
        u_maxRatio: maxRatio,
        u_lineWidth: Math.max(0.6, lineWidth * Math.sqrt(granularity)), // matches CPU generate() floor
        u_ampScale: amplitude * granularity, // amplitude × granularity (scale)
        u_ribbonAlpha: ribbonAlpha,
        u_weavePhase: weavePhase,
      };
    },
  },

  // CPU generate() — required even when gpu present (Node CLI / no-WebGL2).
  // At weavePhase=0 (neutral) this is the static-fallback frame the GPU
  // u_modActive==0.0 branch corresponds to.
  //
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    // The bg fill is inlined rather than taken from `setupPatternRender` so the
    // shuffle sits in the prologue shape the GPU lane replays
    // (`cyclic-gpu-palette.ts`). `setupPatternRender` is exactly this pair
    // (`_setup.ts`), so the PRNG position and the painted bg are unchanged.
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    // Fixed 7 foreground slots, padded — lissajous-weave.frag colors curve `ri`
    // with `paletteRGB(mod(ri, 7) + 1)` against a hard-capped 8-slot uniform, so
    // the CPU must cycle over the same 7 padded slots rather than over the
    // scheme's true (possibly shorter) length.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const ribbons = getParam(options, paramDefs, 'ribbons');
    const maxRatio = getParam(options, paramDefs, 'maxRatio');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    // Granularity (pgen#2109) scales the ribbons. Default 1 = zoom=1.
    const scale = getParam(options, paramDefs, 'granularity');
    const amplitudeMargin = getParam(options, paramDefs, 'amplitude');
    const ribbonAlphaBase = getParam(options, paramDefs, 'ribbonAlpha');
    // Motion param: read straight from params (default 0). When a modulation
    // is active the host pre-pass has already resolved this to the per-frame value.
    const weavePhase = getParam(options, paramDefs, 'weavePhase');

    const cx = width / 2;
    const cy = height / 2;
    const ampX = (width / 2) * amplitudeMargin * scale;
    const ampY = (height / 2) * amplitudeMargin * scale;

    const area = width * height;
    const steps = Math.max(600, Math.min(4000, Math.floor(area / 10)));
    const dt = (Math.PI * 2) / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let ri = 0; ri < ribbons; ri++) {
      const { ratio: [a, b], basePhase } = resolveLissajousRibbonGeometry(maxRatio, ribbons, ri);
      const delta = basePhase + weavePhase;
      const [cr, cg, cb] = fg[ri % fg.length];
      const alpha = ribbonAlphaBase;
      ctx.strokeStyle = `rgba(${cr},${cg},${cb},${alpha})`;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const x = cx + ampX * Math.sin(a * t + delta);
        const y = cy + ampY * Math.sin(b * t);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
