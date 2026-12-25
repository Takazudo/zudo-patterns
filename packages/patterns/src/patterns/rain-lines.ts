import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'rain-lines';

/**
 * Param Modulation unification (pgen#2055 batch 2).
 *
 * `paramDefs` carries the original five static sliders PLUS one new `modulatable`
 * motion-coordinate slider, `scrollY`.
 *
 *  - `scrollY`: normalized vertical scroll offset in [-1, 1] where 1 = one
 *    full canvas-height scroll. The actual pixel offset applied is
 *    `scrollY * height`. Neutral = 0 (no scroll). Range [-1, 1].
 *
 * The old `rain-lines-drift` drove a scroll of `(timeSec / DURATION_SEC) * height`
 * which is equivalent to `tNorm * height`. With a sawtooth LFO at rate=1 and
 * depth=1: `scrollY = 0 + 1 * sawtooth(tNorm)` sweeps [-1, +1]. Multiplied by
 * `height`: [-H, +H]. Since the render uses `((baseY + scrollY*H) mod H + H) mod H`,
 * a scroll from -H to +H traverses the same visual states as 0 to H (the mod
 * wraps both the same way). The loop is value-seamless at the sawtooth boundary.
 */
// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — density → structural ("density" needle + int step),
// windAngle/lineLength → stepped (int), thickness → smooth,
// scrollY → smooth (the scroll motion carrier), granularity → granularity.
// depthLayers → explicit 'structural': it drives linesPerLayer = round(density /
// depthLayers) and the per-layer rand() draw structure (it is a STATIC_PARAM_KEY
// that re-seeds the whole per-line layout), but the key "depthLayers" carries no
// STRUCTURAL_KEY_SUBSTRINGS needle, so the heuristic would mis-classify it 'stepped'.
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'density', label: 'Density', min: 50, max: 500, step: 10, defaultValue: 200 },
  { type: 'slider', key: 'windAngle', label: 'Wind Angle', min: -20, max: 20, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'depthLayers', label: 'Depth Layers', min: 1, max: 4, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  { type: 'slider', key: 'lineLength', label: 'Line Length', min: 20, max: 200, step: 5, defaultValue: 80 },
  { type: 'slider', key: 'thickness', label: 'Thickness', min: 0.5, max: 4, step: 0.5, defaultValue: 1.5 },
  { type: 'slider', key: 'scrollY', label: 'Scroll Y', min: -1, max: 1, step: 0.001, defaultValue: 0 },
  // [hardcoded-const] Per-line angle-jitter spread (was fixed pi/36 = 5°) (pgen#2460).
  // Not seed-randomized: seedRandomize:false. MIRRORED as u_angleJitter in the GPU shader.
  { type: 'slider', key: 'angleJitter', label: 'Angle Jitter', min: 0, max: 0.3, step: 0.01, defaultValue: 0.087, advanced: true },
  // Pattern Granularity Refactor (pgen#2098): B-type granularity control replacing
  // the former global zoom. Seed-randomizes like any slider (pgen#3474) — draws one
  // value; the `granularity: true` flag now marks only the zoom-knob identity
  // (render-path oversample compensation), not a randomization exclusion.
  // Drop-in for `options.zoom`: lineLength/granularity and thickness/granularity.
  // Modulatable per pgen#2185 carve-out (profile 'granularity'): EXPENSIVE full-CPU
  // regen per frame; use sparingly.
  granularityParam(),
];

/**
 * Default modulation preset reproducing the legacy `rain-lines-drift` motion (pgen#2055).
 *
 * The old drift: `scrollOffset = (timeSec / DURATION_SEC) * height = tNorm * height`.
 * A sawtooth LFO at rate=1 depth=1 gives `scrollY = sawtooth(tNorm) ∈ [-1, 1)`.
 * Multiplied by height: `[-H, +H)`. Since `((baseY + scrollY*H) mod H + H) mod H`
 * is equivalent to `((baseY + tNorm*H) mod H + H) mod H` modulo the visual state
 * (the full canvas height is the period), this reproduces the old scroll exactly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  scrollY: {
    paramKey: 'scrollY',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1.0],
  },
};

/**
 * Rain Lines (雨線) — Dense near-vertical diagonal lines simulating rainfall.
 *
 * Unified from the former static `rain-lines` + animated `rain-lines-drift`
 * (pgen#2055 batch 2). At `scrollY=0` the pattern is the original static rain-lines,
 * byte-identical to the pre-epic render. Motion comes from the modulatable
 * scrollY param driven by `defaultModulations`.
 */
// scheme-mode: semantic — bg + single rain-line color (atmospheric streaks)
export const rainLines: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rain Lines',
  description: 'Dense near-vertical diagonal lines simulating rainfall — a common manga atmospheric effect',
  paramDefs,
  defaultModulations,
  // Legacy routing hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note).
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./rain-lines.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // We deliberately do NOT call `randomizeDefaults` here (dispatcher supplies
      // rand: () => 0). See rain-lines.frag for documented deltas.
      // Granularity (pgen#2098): dedicated granularity slider replaces global zoom
      // (B-type). Default 1 → division is identity → byte-identical to today.
      const granularity = getParam(options, paramDefs, 'granularity');
      const density = Math.max(1, getParam(options, paramDefs, 'density'));
      const windAngleDeg = getParam(options, paramDefs, 'windAngle');
      const depthLayers = getParam(options, paramDefs, 'depthLayers');
      const lineLength = getParam(options, paramDefs, 'lineLength') / granularity;
      const thickness = getParam(options, paramDefs, 'thickness') / granularity;
      const windAngleRad = (windAngleDeg * Math.PI) / 180;
      // Already-modulated scrollY (resolveModulatedParams ran host-side).
      // Neutral = 0 (no scroll). The shader uses scrollY directly as a fraction
      // of canvas height.
      const scrollY = getParam(options, paramDefs, 'scrollY');
      // Angle jitter spread (pgen#2460: exposed slider, was hardcoded pi/36 in GPU shader).
      const angleJitter = getParam(options, paramDefs, 'angleJitter');

      return {
        u_density: density,
        u_windAngle: windAngleRad,
        u_depthLayers: depthLayers,
        u_lineLength: lineLength,
        u_thickness: thickness,
        u_scrollY: scrollY,
        u_angleJitter: angleJitter,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `scrollY` is excluded automatically (symmetric motion-offset slider,
    // default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    ctx.fillStyle = getRole(colorScheme, 'bg');
    ctx.fillRect(0, 0, width, height);

    const density = getParam(options, paramDefs, 'density');
    const windAngle = getParam(options, paramDefs, 'windAngle');
    const depthLayerCount = getParam(options, paramDefs, 'depthLayers');
    // Granularity (pgen#2098): dedicated granularity slider replaces global zoom
    // (B-type). Default 1 → division is identity → byte-identical to today.
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseLineLength = getParam(options, paramDefs, 'lineLength') * (Math.min(width, height) / 800) / granularity;
    const baseThickness = getParam(options, paramDefs, 'thickness') / granularity;
    const rainColor = getRole(colorScheme, 'fg');

    // Motion param: read straight from params (default 0). With modulation active
    // the host pre-pass has resolved this to the per-frame value. At 0 = no scroll.
    const scrollYFrac = getParam(options, paramDefs, 'scrollY');
    // Pixel offset: scrollYFrac * height. Nonzero motion is normalized to one
    // canvas-height period below; zero deliberately retains the legacy static
    // draw path byte-for-byte.
    const scrollOffset = scrollYFrac * height;
    const scrolling = scrollOffset !== 0;
    const wrappedScrollOffset = scrolling
      ? ((scrollOffset % height) + height) % height
      : 0;
    // Angle jitter spread in radians (pgen#2460: exposed slider, was hardcoded pi/36).
    const angleJitterSpread = getParam(options, paramDefs, 'angleJitter');

    const windRad = (windAngle * Math.PI) / 180;
    const linesPerLayer = Math.round(density / depthLayerCount);

    ctx.lineCap = 'round';

    for (let layer = 0; layer < depthLayerCount; layer++) {
      const t = depthLayerCount > 1 ? layer / (depthLayerCount - 1) : 1.0;

      const baseOpacity = 0.15 + t * 0.65;
      const lineWidth = baseThickness * (0.3 + t * 0.7);
      const lengthFactor = 0.4 + t * 0.6;

      for (let i = 0; i < linesPerLayer; i++) {
        // CONVENTION 1: use the EXACT rand() call structure and Y-range formula
        // from the original static `rain-lines.ts` to preserve byte-stable output.
        //
        // Original static rain-lines formula:
        //   startY = rand() * (height + margin) - margin * 0.5
        // (range extends beyond canvas, Canvas 2D clips naturally)
        //
        // The old rain-lines-drift changed baseY to rand() * height (strict [0,H))
        // to enable seamless modular wrap — but this breaks byte-stability. Keep
        // the original range and branch only when motion is nonzero.
        const margin = baseLineLength;
        const startX = rand() * (width + margin * 2) - margin;
        const startY = rand() * (height + margin) - margin * 0.5;

        const angleJitter = (rand() - 0.5) * angleJitterSpread;
        const lineAngle = windRad + angleJitter;

        const lineLen = baseLineLength * lengthFactor * (0.6 + rand() * 0.8);
        const opacity = Math.min(1, baseOpacity * (0.8 + rand() * 0.4));
        const widthJitter = 0.7 + rand() * 0.6;

        // At scrollOffset=0 this remains exactly the old static rain-lines.
        // During motion, wrap every translated start into [0, height) so a late
        // positive/negative phase cannot move the entire CPU field off-canvas.
        const yDraw = scrolling
          ? (((startY + wrappedScrollOffset) % height) + height) % height
          : startY;

        const dx = Math.sin(lineAngle) * lineLen;
        const dy = Math.cos(lineAngle) * lineLen;

        ctx.strokeStyle = withAlpha(rainColor, opacity);
        ctx.lineWidth = lineWidth * widthJitter;

        ctx.beginPath();
        ctx.moveTo(startX, yDraw);
        ctx.lineTo(startX + dx, yDraw + dy);
        ctx.stroke();
        if (scrolling) {
          // Paint adjacent periodic copies so a streak crossing either vertical
          // seam remains continuous. These extra strokes are deliberately absent
          // from the neutral branch, preserving its compatibility snapshot.
          ctx.beginPath();
          ctx.moveTo(startX, yDraw - height);
          ctx.lineTo(startX + dx, yDraw + dy - height);
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(startX, yDraw + height);
          ctx.lineTo(startX + dx, yDraw + dy + height);
          ctx.stroke();
        }
      }
    }
  },
};
