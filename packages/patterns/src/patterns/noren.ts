import type { ParamDef, ParamModulation, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hashString,
  hexToRgb,
  randomizeDefaults,
  shuffleArray,
} from '@takazudo/zudo-patterns-sdk';

/**
 * Loop period in seconds — retained as the legacy `animatable` routing hint
 * duration. The actual time-domain sweep now lives in the modulatable
 * `swayPhase` param (see the unification note below), not an internal
 * `timeRate * timeSec` term.
 */
const DURATION_SEC = 4;

/**
 * Noren — Japanese fabric door-curtain.
 *
 * Vertical color strips of randomized length hang from the top edge and gently
 * sway side-to-side as if blown by ambient air. Multiple back-to-front rows of
 * strips with slightly desaturated/darker tones give a fake-3D depth cue.
 *
 * Param Modulation unification (pgen#2064)
 *   The pattern is STATIC at the time-domain entry. The legacy animation was
 *   driven by a single global phase ramp `phaseTime = (2π / DURATION_SEC) * t`
 *   injected into `sin(phaseTime + phaseOffset + sliceY / stiffness)`. That ramp
 *   is now the modulatable motion param `swayPhase` (radians, default 0). The
 *   `defaultModulations` preset reproduces the old "blown by air" sway exactly.
 *
 *   IMPORTANT — why the motion param is the PHASE, not swayAmp/stiffness:
 *   `swayAmp` and `stiffness` are STATIC shape sliders (amplitude envelope and
 *   per-slice wave-down). The only TIME-dependent quantity in the old code was
 *   the phase ramp added INSIDE the sin(). The legacy ramp is LINEAR in time, so
 *   the faithful LFO is a SAWTOOTH (a sine LFO injected as a phase offset would
 *   be frequency modulation, `sin(φ + sin(2πτ))`, not the legacy ramp). The
 *   sawtooth at rate 1, depth π gives `swayPhase = π·(2τ − 1) = 2πτ − π`, i.e.
 *   the legacy `phaseTime` minus a constant π — a harmless half-loop time-shift
 *   (same frame set) that is seamless because sin/cos are 2π-periodic (the
 *   sawtooth's 2-unit value jump = a full 2π phase jump ⇒ identical pixels at
 *   the loop seam).
 *
 * Sway model (unchanged geometry)
 *   dx(strip, sliceY) = stripAmp * (sliceY / stripLen) * sin(swayPhase + phase + sliceY / stiffness)
 * The `(sliceY / stripLen)` hang factor pins the top edge (the rod) to zero
 * displacement and lets the free bottom edge swing the full amplitude — the
 * physical hanging-cloth feel. The `sliceY / stiffness` term makes a slow wave
 * run down the strip's length so taller strips appear to ripple along their
 * length, the "blown by air" feel called out in the spec.
 *
 * Determinism
 *   Every per-strip quantity (width, height, base-x, color index, sway phase,
 *   sway amplitude) is hashed from cell coordinates (layer + strip index).
 *   `rand()` is consumed only for `randomizeDefaults()` (one draw per slider,
 *   per `getStaticParamKeys(paramDefs)`) and `shuffleArray()` (palette
 *   permutation). No `rand()` advancement happens inside the per-frame render
 *   loop — same seed + same swayPhase produces identical pixels.
 *
 * Backend
 *   CPU-only. The runtime stamps `data-render-backend="cpu-worker"` on the
 *   canvas because no `gpu` module is declared. CLI and OGP render via the
 *   same `generate()` function.
 */
const paramDefs: ParamDef[] = [
  // Approximate number of strips across the canvas width. A-type granularity
  // (no granularity:true flag); 'density' needle → heuristic 'structural'.
  { type: 'slider', key: 'stripDensity', label: 'Strip Density (Granularity)', min: 20, max: 80, step: 1, defaultValue: 42 },
  // Depth layers stacked back-to-front for fake-3D depth. 'rows' needle → heuristic 'structural'.
  { type: 'slider', key: 'depthRows', label: 'Depth Rows', min: 1, max: 4, step: 1, defaultValue: 3 },
  // Maximum sway amplitude in pixels (horizontal displacement at the strip's bottom).
  { type: 'slider', key: 'swayAmp', label: 'Sway Amplitude', min: 0, max: 40, step: 1, defaultValue: 16 },
  // Vertical wavelength scale of the sway wave (higher = longer wave running
  // down a strip, i.e. stiffer cloth).
  { type: 'slider', key: 'stiffness', label: 'Stiffness', min: 40, max: 400, step: 10, defaultValue: 160 },
  // Min strip length as a fraction of canvas height (0..1). Max is always 1.0.
  { type: 'slider', key: 'minLength', label: 'Min Length', min: 0.3, max: 0.95, step: 0.05, defaultValue: 0.55 },
  // Horizontal slice height in pixels — small slices = smoother wave but slower render.
  { type: 'slider', key: 'sliceHeight', label: 'Slice Height', min: 1, max: 6, step: 1, defaultValue: 2 },
  // MOTION PARAM (pgen#2064): global sway phase in radians, injected into the sway
  // sine. Neutral = 0 (the static t=0 frame). Range [-2π, 2π] comfortably holds
  // the legacy ±π swing without clipping the modulation depth. Modulatable.
  { type: 'slider', key: 'swayPhase', label: 'Sway Phase', min: -6.283185, max: 6.283185, step: 0.01, defaultValue: 0 },
  // Exposed hidden constants (pgen#2459):
  // Depth shading floor — far layers darkened to this fraction (rest: + layerT * (1-floor)).
  // Default 0.55 preserves current look (noren.ts:187). seedRandomize:false (hardcoded-const).
  { type: 'slider', key: 'depthShadeFloor', label: 'Depth Shade Floor', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.55, advanced: true },
  // Depth alpha floor — far layers at this opacity (rest: + layerT * (1-floor)).
  // Default 0.7 preserves current look (noren.ts:188). seedRandomize:false (hardcoded-const).
  { type: 'slider', key: 'depthAlphaFloor', label: 'Depth Alpha Floor', min: 0.3, max: 1.0, step: 0.05, defaultValue: 0.7, advanced: true },
  // Strip width band — strips are this-to-100% of slot pitch.
  // Default 0.7 preserves current look (noren.ts:210). seedRandomize:false (hardcoded-const).
  { type: 'slider', key: 'stripWidthRatio', label: 'Strip Width Min', min: 0.5, max: 1.0, step: 0.05, defaultValue: 0.7, advanced: true },
];

/**
 * Default modulation preset reproducing the legacy noren sway (pgen#2064).
 *
 * Old time term: `phaseTime = (2π / DURATION_SEC) * t`, a LINEAR phase ramp over
 * the loop. A sawtooth LFO at rate 1 depth π gives a linear sweep over a full
 * 2π span. `phase: 0.5` aligns the sweep so τ=0 maps to swayPhase=0 — the legacy
 * rest pose / static t=0 frame — making the playback start frame-faithful:
 * `swayPhase = π·(2·frac(τ + 0.5) − 1)`, which is 0 at τ=0 and ramps through
 * ±π over the loop. Value-seamless at the seam: the sawtooth's discontinuity is
 * a full 2π phase jump, and sin/cos are 2π-periodic, so the wrap renders
 * identical pixels. (The exact LFO phase does not affect the reproduced motion
 * SHAPE — see the Convention 1 corollary; it only shifts which frame is the
 * playback start.)
 */
const defaultModulations: Record<string, ParamModulation> = {
  swayPhase: {
    paramKey: 'swayPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0.5 }],
    depths: [Math.PI],
  },
};

// scheme-mode: semantic — bg + hanging cloth strip colors from fg pool
export const noren: PatternGenerator = {
  name: 'noren',
  displayName: 'Noren',
  description:
    'Vertical hanging fabric strips swaying gently as if blown by air — Japanese door-curtain (noren)',
  paramDefs,
  defaultModulations,
  // Legacy routing hint so chooseRenderPath still treats noren as animatable
  // during the modulation-graph transition (spec §9 AnimatableMeta note).
  animatable: {
    defaultDurationMs: DURATION_SEC * 1000,
    defaultFps: 30,
    loopable: true,
  },
  // CPU-only pattern, per-slice fillRect loop. Estimated low-cost tier
  // pending a C2 audit re-run; mirrors the ballpark of rain-lines-drift
  // (similar per-frame draw shape: many small primitives).
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `swayPhase` is excluded automatically (symmetric motion-offset slider,
    // default 0) and is NOT seeded.
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    // Background: palette[0] (the curtain hangs in front of the room).
    ctx.fillStyle = colorScheme.palette[0];
    ctx.fillRect(0, 0, width, height);

    // Foreground pool: palette[1..7], shuffled so the per-seed color
    // assignment varies. Hashed color indices then pick into this shuffled
    // pool so same seed → same row of colors across all frames.
    const fgColors = shuffleArray(colorScheme.palette.slice(1), rand);
    if (fgColors.length === 0) return; // guard for malformed schemes

    const stripDensity = getParam(options, paramDefs, 'stripDensity');
    const depthRows = getParam(options, paramDefs, 'depthRows');
    const swayAmp = getParam(options, paramDefs, 'swayAmp');
    const stiffness = getParam(options, paramDefs, 'stiffness');
    const minLength = getParam(options, paramDefs, 'minLength');
    const sliceHeight = Math.max(1, Math.round(getParam(options, paramDefs, 'sliceHeight')));
    const depthShadeFloor = getParam(options, paramDefs, 'depthShadeFloor');
    const depthAlphaFloor = getParam(options, paramDefs, 'depthAlphaFloor');
    const stripWidthRatio = getParam(options, paramDefs, 'stripWidthRatio');

    // Motion param (pgen#2064): global sway phase in radians. Read straight from
    // params (default 0 ⇒ the static t=0 frame). With modulation active the host
    // pre-pass (resolveModulatedParams) has resolved this to the per-frame value.
    const swayPhase = getParam(options, paramDefs, 'swayPhase');

    // Effective strip count (stripDensity is the granularity-bearing slider).
    const effectiveStrips = Math.max(4, Math.round(stripDensity));
    const pitch = width / effectiveStrips;

    // Pre-parse fg colors to RGB so we don't re-parse on every slice.
    const fgRgb = fgColors.map((c) => hexToRgb(c));

    // Draw layers back-to-front so foreground strips overlap background
    // strips with the painter's-algorithm depth cue.
    for (let layer = 0; layer < depthRows; layer++) {
      // t=0 for far/background layer, t=1 for front layer.
      const layerT = depthRows > 1 ? layer / (depthRows - 1) : 1;

      // Depth shading: background rows are darker (recede) and slightly more
      // transparent; foreground row is at full intensity. RGB scaling +
      // alpha together fake atmospheric depth without an HSL conversion.
      const depthShade = depthShadeFloor + layerT * (1 - depthShadeFloor);
      const depthAlpha = depthAlphaFloor + layerT * (1 - depthAlphaFloor);

      // Slight per-layer horizontal stagger so background strips don't sit
      // exactly behind foreground strips.
      const layerOffsetX =
        ((hashString(`noren:layer:${layer}`) / 0x1_0000_0000) - 0.5) * pitch * 0.8;

      // Iterate one extra slot left and right so swayed strips at the edges
      // don't leave gaps when displaced inward.
      for (let i = -1; i <= effectiveStrips; i++) {
        // Stable per-strip hash key — layer included so each row has its own
        // randomization fingerprint at the same strip index.
        const stripKey = `noren:${layer}:${i}`;
        const hWidth = hashString(stripKey + ':w') / 0x1_0000_0000;
        const hLen = hashString(stripKey + ':len') / 0x1_0000_0000;
        const hColor = hashString(stripKey + ':color') / 0x1_0000_0000;
        const hPhase = hashString(stripKey + ':phase') / 0x1_0000_0000;
        const hAmp = hashString(stripKey + ':amp') / 0x1_0000_0000;
        const hJitterX = hashString(stripKey + ':x') / 0x1_0000_0000;

        // Per-strip width: stripWidthRatio–100% of slot pitch. Slight overlap creates
        // visible vertical seams between strips, which is the noren look.
        const stripWidth = pitch * (stripWidthRatio + hWidth * (1 - stripWidthRatio));

        // Per-strip length: minLength..1.0 of canvas height. The hanging edge
        // is irregular — different strips reach different depths.
        const stripLen = height * (minLength + hLen * (1 - minLength));

        // Base x at the slot center, plus per-strip jitter inside the slot
        // and a per-layer stagger.
        const slotCenter = (i + 0.5) * pitch;
        const baseX = slotCenter + (hJitterX - 0.5) * pitch * 0.3 + layerOffsetX;

        // Per-strip sway parameters: phase 0..2π, amplitude 50%–100% of swayAmp.
        const phaseOffset = hPhase * Math.PI * 2;
        const stripAmpMax = swayAmp * (0.5 + hAmp * 0.5);

        // Per-strip color from the shuffled fg pool.
        const colorIdx = Math.floor(hColor * fgRgb.length) % fgRgb.length;
        const [br, bg, bb] = fgRgb[colorIdx];

        // Render the strip as a stack of small horizontal slices, each shifted
        // by the sway formula. Slices accumulate the wave running down the
        // strip via (sy / stiffness).
        for (let sy = 0; sy < stripLen; sy += sliceHeight) {
          // Sway grows from 0 at the top (rod) to stripAmpMax at the bottom —
          // the rod end is anchored, the free end swings most.
          const hangFactor = sy / stripLen; // 0 at top, 1 at bottom
          const wavePhase = swayPhase + phaseOffset + sy / stiffness;
          const dx = stripAmpMax * hangFactor * Math.sin(wavePhase);

          // Per-slice lightness modulation: the slice gets slightly darker at
          // the extremes of the sway (when the cloth is most tilted) and
          // brightest at rest, faking the catch-the-light feel of a real
          // fabric edge as it turns through the air. cos(wavePhase) is in
          // [-1, 1]; |cos| in [0, 1]; shading band is ±7.5%.
          const sliceEdge = 1.0 - 0.075 * Math.abs(Math.cos(wavePhase));
          const shade = depthShade * sliceEdge;

          const r = Math.max(0, Math.min(255, Math.round(br * shade)));
          const g = Math.max(0, Math.min(255, Math.round(bg * shade)));
          const b = Math.max(0, Math.min(255, Math.round(bb * shade)));
          ctx.fillStyle = `rgba(${r},${g},${b},${depthAlpha})`;

          // Strips hang from the top of the canvas. Centre slice on baseX+dx.
          const x = baseX - stripWidth / 2 + dx;
          // +1 px height overdraw fills any AA seam between adjacent slices;
          // all slices share the same wave formula so loop seamlessness is
          // unaffected.
          ctx.fillRect(x, sy, stripWidth, sliceHeight + 1);
        }
      }
    }
  },
};
