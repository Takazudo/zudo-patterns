import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { hashString } from '@takazudo/zudo-patterns-sdk';
// GPU module. The .frag source is loaded lazily via `loadFragSource` (a
// per-pattern dynamic import) so it stays out of the eager bundle (pgen#3485).
// The .frag file is the
// user-source half of the assembled shader; the runtime side (use-gpu-canvas
// hook) wraps it with the standard lib chunks via assembleShader() before
// compile.
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'concentration-lines';

/**
 * Param Modulation unification (pgen#2056, Batch 3).
 *
 * `paramDefs` carries the original six STATIC sliders PLUS one new
 * `modulatable` pulse-displacement slider, `pulsePhase`.
 *
 * The former `pulseDepth` slider is REPLACED by `pulsePhase` (neutral 0):
 * the legacy formula was:
 *   pulse = sin(perLinePhase − globalPhase * speedInteger)
 *   lengthFactor = 1 − pulseDepth·0.5·(1 − pulse)
 *   alphaFactor  = 1 + pulseDepth·0.5·pulse
 *
 * Decomposing: `pulsePhase` captures the global amplitude-modulated pulse.
 * At `pulsePhase=0`, lengthFactor=1 and alphaFactor=1 → static concentration
 * lines. The per-line phase stagger is reproduced by keeping a per-line
 * `sin(perLinePhase_hash)` term in the render formula.
 *
 * Range note: the legacy pulseDepth ran 0–100 (percentage). The displacement
 * `pulsePhase ∈ [-1, 1]` directly maps the sine range; the pulse formulas
 * multiply by 0.5·pulseDepth/100. For the default modulation depth = 0.6
 * (legacy pulseDepth default 60 → 60/100 = 0.6).
 */
const paramDefs: ParamDef[] = [
  {
    key: 'lineCount',
    label: 'Line Count',
    type: 'slider',
    min: 100,
    max: 500,
    step: 10,
    defaultValue: 200,
    // pgen#2190 flow-a: key contains 'count' → pgen#2187 heuristic resolves 'structural'
    // (re-seeds the radial line layout); no explicit profile needed.
  },
  {
    key: 'innerRadius',
    label: 'Inner Radius (%)',
    type: 'slider',
    min: 5,
    max: 40,
    step: 1,
    defaultValue: 15,
  },
  {
    key: 'lineWidthRange',
    label: 'Line Width Range',
    type: 'slider',
    min: 1,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'jitter',
    label: 'Jitter',
    type: 'slider',
    min: 0,
    max: 100,
    step: 1,
    defaultValue: 30,
  },
  {
    key: 'centerOffsetX',
    label: 'Center Offset X (%)',
    type: 'slider',
    min: -30,
    max: 30,
    step: 1,
    defaultValue: 0,
  },
  {
    key: 'centerOffsetY',
    label: 'Center Offset Y (%)',
    type: 'slider',
    min: -30,
    max: 30,
    step: 1,
    defaultValue: 0,
  },
  {
    key: 'pulsePhase',
    label: 'Pulse Displacement',
    type: 'slider',
    min: -1,
    max: 1,
    step: 0.05,
    defaultValue: 0,
  },
  // Pattern Granularity Refactor (pgen#2096): per-pattern granularity control
  // replacing the former global "zoom" knob. B-type — a dedicated granularity
  // slider via M1 (granularity: true). At the default (1) the render is
  // byte-identical to the pre-refactor zoom=1 output. Seed-randomizes like any
  // ordinary slider (pgen#3474) — it is part of getStaticParamKeys(paramDefs).
  // pgen#2190 flow-a: deliberately NOT modulatable — granularity modulation forces
  // full CPU regen per frame (no GPU fast-path); pattern does not opt in.
  granularityParam(),
  // Inner-to-outer taper ratio — hardcoded-const: innerLineWidth = outerLineWidth*0.1.
  // Controls the taper from thin inner edge to thick outer edge.
  // Mirrored in the GPU shader as u_taperRatio.
  {
    key: 'taperRatio',
    label: 'Inner Taper',
    type: 'slider',
    min: 0.0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.1,
    advanced: true,
  },
];

/**
 * Default modulation preset reproducing concentration-lines-pulse–style motion
 * (pgen#2056, spec §9 row 12). The legacy formula:
 *   pulse = sin(perLinePhase − globalPhase·speedInteger)
 * where speedInteger ∈ {1,2} and globalPhase = 2π·τ.
 *
 * Decomposed: pulsePhase drives the amplitude; per-line sin(perLinePhase_hash)
 * stagers the timing (hash-derived, same statistical distribution as rand-
 * derived per-line phase). Rate = 1 (representative lower speed, as in the
 * old speed=1 case). Depth = pulseDepth_default / 100 = 60/100 = 0.6.
 *
 * The modulation engine produces: pulsePhase(τ) = 0.6 * sin(2πτ).
 * Combined with the per-line sin(cellPhase) stagger, the output approximates
 * the old pulse wavefront effect.
 */
const DEFAULT_PULSE_DEPTH = 0.6; // legacy pulseDepth default 60 → /100
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [DEFAULT_PULSE_DEPTH],
  },
};

/**
 * Concentration Lines (集中線) — radial lines converging to a focal point.
 * The iconic manga visual expression for shock, surprise, and dramatic emphasis.
 *
 * Unified from the former static `concentration-lines` + animated
 * `concentration-lines-pulse` (pgen#2056, Batch 3). The static look is unchanged;
 * the pulse motion now lives in the modulatable `pulsePhase` slider driven by
 * `defaultModulations`.
 *
 * When pulsePhase=0: identical to the pre-epic static concentration-lines.
 * When modulated: per-line length and alpha are modulated by
 *   pulse_i = pulsePhase * sin(perLinePhaseHash_i)
 * which staggered the individual lines like the old per-line phase approach,
 * approximating the wavefront sweep effect.
 */
// scheme-mode: semantic — bg + single line color (radial manga lines)
export const concentrationLines: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Concentration Lines',
  description: 'Manga-style radial lines converging to a focal point for dramatic emphasis',
  paramDefs,
  defaultModulations,
  // SKIP-REASON — sectorCount (rng-choice 4..7) and densityDepth (rng-scalar
  // 0.5..2.0 per sector): the GPU shader derives both via hash functions with
  // no uniform path; adding sliders would require restructuring the GPU parity
  // and a per-sector uniform array, which is a larger refactor than the value
  // of these "lower-value polish" controls justifies at this time.

  // Kept as a legacy hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note). Motion comes
  // from the default modulation preset, not from this metadata.
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  // perf score inherited from concentration-lines-pulse.
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  /**
   * GPU acceleration module. The `u_pulsePhase` uniform is the already-modulated
   * per-frame value from `resolveModulatedParams`. The shader contains NO time math.
   */
  gpu: {
    loadFragSource: () => import('./concentration-lines.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const { width, height } = options;

      const lineCount = getParam(options, paramDefs, 'lineCount');
      const innerRadiusPct = getParam(options, paramDefs, 'innerRadius');
      const lineWidthRange = getParam(options, paramDefs, 'lineWidthRange');
      const jitter = getParam(options, paramDefs, 'jitter');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const centerOffsetX = getParam(options, paramDefs, 'centerOffsetX');
      const centerOffsetY = getParam(options, paramDefs, 'centerOffsetY');
      // Granularity replaces the former global zoom. Default 1 ⇒ byte-identical
      // to the pre-refactor zoom=1 output (same `/ granularity` divisor math).
      const granularity = getParam(options, paramDefs, 'granularity');

      // Focal point in pixel space — mirrors CPU `cx, cy` computation.
      const cx = width / 2 + (centerOffsetX / 100) * width;
      const cy = height / 2 + (centerOffsetY / 100) * height;

      // Inner radius in pixels — matches CPU formula.
      const baseSize = Math.min(width, height);
      const innerRadius = ((innerRadiusPct / 100) * baseSize) / granularity;

      // Outer radius — canvas diagonal, same as CPU `diagonal`.
      const outerRadius = Math.sqrt(width * width + height * height);

      // Line width in pixels — granularity-corrected, matches CPU formula.
      const lineWidthPx = lineWidthRange / granularity;

      const taperRatio = getParam(options, paramDefs, 'taperRatio');

      return {
        u_lineCount: lineCount,
        u_innerRadius: innerRadius,
        u_outerRadius: outerRadius,
        u_lineWidthRange: lineWidthPx,
        u_jitter: jitter / 100,  // normalised [0,1]
        u_pulsePhase: pulsePhase,
        u_center: [cx, cy],
        u_taperRatio: taperRatio,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `pulsePhase` and `centerOffsetX/Y` are excluded automatically (symmetric
    // motion-offset sliders, default 0) — fixing the reverse bug where the old
    // local list force-included centerOffsetX/Y (pgen#3592).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const bg = getRole(colorScheme, 'bg');
    const lineColor = getRole(colorScheme, 'fg');

    // Fill background
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const innerRadiusPct = getParam(options, paramDefs, 'innerRadius');
    const lineWidthRange = getParam(options, paramDefs, 'lineWidthRange');
    const jitterParam = getParam(options, paramDefs, 'jitter');
    const centerOffsetX = getParam(options, paramDefs, 'centerOffsetX');
    const centerOffsetY = getParam(options, paramDefs, 'centerOffsetY');
    // Pulse displacement. Read straight from params (default 0). When a
    // modulation is active the host pre-pass has already resolved this to the
    // per-frame value; with no modulation it is 0 and the cascade is identical
    // to the old static pattern.
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    // Granularity replaces the former global zoom (default 1 ⇒ byte-identical).
    const granularity = getParam(options, paramDefs, 'granularity');

    // Focal point (center with optional offset)
    const cx = width / 2 + (centerOffsetX / 100) * width;
    const cy = height / 2 + (centerOffsetY / 100) * height;

    // Inner exclusion radius — clear zone around the focal point
    const baseSize = Math.min(width, height);
    const innerRadius = ((innerRadiusPct / 100) * baseSize) / granularity;

    // Outer extent — reach past the canvas diagonal to ensure full coverage
    const diagonal = Math.sqrt(width * width + height * height);
    const outerRadius = diagonal;

    // Angular jitter factor — how much each line deviates from uniform spacing
    const maxJitter = ((jitterParam / 100) * ((Math.PI * 2) / lineCount)) * 2;

    // Line width at outer edge (thick) and inner edge (thin)
    const taperRatio = getParam(options, paramDefs, 'taperRatio');
    const outerLineWidth = (lineWidthRange / granularity) * (1 + rand() * 0.5);
    const innerLineWidth = Math.max(0.5, outerLineWidth * taperRatio);

    // Pre-compute per-line angles with jitter for organic feel
    // Distribute density variation: some angular sectors get more lines
    const sectorCount = Math.max(4, Math.floor(rand() * 4 + 4)); // 4-8 sectors
    const sectorBoosts: number[] = [];
    for (let s = 0; s < sectorCount; s++) {
      sectorBoosts.push(0.5 + rand() * 1.5); // density multiplier per sector
    }

    const angleStep = (Math.PI * 2) / lineCount;

    ctx.save();

    for (let i = 0; i < lineCount; i++) {
      const baseAngle = i * angleStep;
      const jitterOffset = (rand() * 2 - 1) * maxJitter;
      const angle = baseAngle + jitterOffset;

      // Direction unit vector from focal point outward
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);

      // Per-line hash-derived phase for staggered pulse timing.
      // CPU: previously rand()-driven perLinePhase. Unified: hash-derived so it
      // does NOT consume a rand() call (keeps static output byte-stable with
      // Convention 1 — rand stream unchanged from old static pattern).
      const perLinePhase = (hashString(`concentrationLines,${i},phase`) / 0x1_0000_0000) * Math.PI * 2;

      // Pulse value: pulsePhase * sin(perLinePhase).
      // At pulsePhase=0: pulse=0 → static (no length/alpha modulation).
      // When modulated: each line pulses with its own phase offset → wavefront effect.
      const pulse = pulsePhase * Math.sin(perLinePhase);

      // Length modulation: pulse ∈ [-1, 1] (when pulsePhase=1)
      // → factor ∈ [1 - 0.5, 1 + 0.5]. At pulsePhase=0 → factor=1 (full length).
      const lengthFactor = 1 + pulse * 0.5;
      const drawnOuterRadius = innerRadius + (outerRadius - innerRadius) * Math.max(0.05, lengthFactor);

      // Alpha modulation: pulse ∈ [-1, 1] → alphaFactor ∈ [0.5, 1.5].
      const alphaFactor = 1 + pulse * 0.5;

      // Inner and outer points of the line
      const ix = cx + dx * innerRadius;
      const iy = cy + dy * innerRadius;
      const ox = cx + dx * drawnOuterRadius;
      const oy = cy + dy * drawnOuterRadius;

      // Line width tapers: thicker at outer edge, thinner near center
      const perpX = -dy;
      const perpY = dx;

      const halfInner = innerLineWidth * 0.5;
      // Outer half-width: random variation around outerLineWidth (all in pixels)
      const halfOuter = outerLineWidth * (0.5 + rand() * 0.75);

      // Alpha variation for density feel — normalize angle to [0, 2π) before mapping to sector
      const normalizedAngle = ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const sectorIndex = Math.floor((normalizedAngle / (Math.PI * 2)) * sectorCount) % sectorCount;
      const densityBoost = sectorBoosts[sectorIndex];
      const baseAlpha = Math.min(1, (0.6 + rand() * 0.4) * densityBoost);
      const alpha = Math.max(0, Math.min(1, baseAlpha * alphaFactor));

      ctx.fillStyle = withAlpha(lineColor, alpha);
      ctx.beginPath();

      // Trapezoid: inner narrow edge → outer wide edge
      ctx.moveTo(ix + perpX * halfInner, iy + perpY * halfInner);
      ctx.lineTo(ix - perpX * halfInner, iy - perpY * halfInner);
      ctx.lineTo(ox - perpX * halfOuter, oy - perpY * halfOuter);
      ctx.lineTo(ox + perpX * halfOuter, oy + perpY * halfOuter);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  },
};
