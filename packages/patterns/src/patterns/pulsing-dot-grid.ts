import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, hexToRgb, hashString } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
// GPU module. The .frag source is loaded lazily via `loadFragSource` (a
// per-pattern dynamic import) so it stays out of the eager bundle (pgen#3485).
// The .frag file is the
// user-source half of the assembled shader; the runtime side (use-gpu-canvas
// hook) wraps it with the standard lib chunks via assembleShader() before
// compile.

/**
 * Number of breathing cycles per 4 s loop — preserved from the pre-epic twin.
 * This constant is only used by the .frag; the CPU path now reads pulsePhase
 * directly from params (the host pre-pass resolves it per-frame).
 */
const PATTERN_NAME = 'pulsing-dot-grid';

/**
 * Hash-derived gridDensity / baseR for the GPU path.
 *
 * The dispatcher (use-gpu-canvas) supplies `rand: () => 0` to buildUniforms —
 * randomizeDefaults would always pick the slider minimum. Instead we hash the
 * pattern name to land on stable values inside the spec ranges (gridDensity
 * in [10, 28], baseR in [0.15, 0.35]). Same recipe as halftone-pulse's
 * GPU_BASE_ANGLE / GPU_PULSE_SPEED.
 */
const HASH_DENSITY_T = (hashString(PATTERN_NAME + 'density') / 0x1_0000_0000);
const HASH_BASER_T = (hashString(PATTERN_NAME + 'baseR') / 0x1_0000_0000);
const GPU_GRID_DENSITY = 10 + HASH_DENSITY_T * 18; // [10, 28]
const GPU_BASE_R = 0.15 + HASH_BASER_T * 0.2; // [0.15, 0.35]

/**
 * Param Modulation unification (pgen#2056, Batch 3).
 *
 * `paramDefs` carries the original two STATIC sliders (`gridDensity`, `baseR`)
 * PLUS one new `modulatable` pulse-displacement slider, `pulsePhase`.
 *
 * The former `pulseAmp` slider is REPLACED by `pulsePhase` (neutral 0): the
 * legacy formula was `radius = baseR·(1 + pulseAmp·sin(rate·t + perCellPhase))`.
 * Decomposing: the time-varying part is `pulseAmp·sin(...)`, which is exactly
 * what the modulation engine now drives. At `pulsePhase = 0`, the radius is
 * just `baseR` — the static dot-grid output. The default modulation preset
 * carries the legacy `pulseAmp` default (0.4) as the LFO depth.
 *
 * Range note: the legacy pulseAmp ran from 0.1 to 0.6, so the displacement
 * `pulsePhase` swings in [-0.6, 0.6] around 0. A [-1, 1] range (step 0.05,
 * default 0) comfortably holds ±0.6 with headroom.
 */
// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — gridDensity → structural ("density" needle + int step;
// it is the A-type granularity LABEL but has no `granularity` flag, so it resolves
// structural, not 'granularity' — correct, as it re-seeds the grid layout),
// baseR → smooth, pulsePhase → smooth (the pulse motion carrier).
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDensity', label: 'Grid Density (Granularity)', min: 10, max: 28, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'baseR', label: 'Base Radius', min: 0.15, max: 0.35, step: 0.01, defaultValue: 0.25 },
  { type: 'slider', key: 'pulsePhase', label: 'Pulse Displacement', min: -1, max: 1, step: 0.05, defaultValue: 0 },
];

/**
 * Default modulation preset reproducing the legacy pulsing-dot-grid animation
 * (pgen#2056, spec §9 row 11). The old formula:
 *   radius = baseR * (1 + pulseAmp * sin(timeRate * timeSec + perCellPhase))
 * decomposed: pulsePhase = pulseAmp * sin(timeRate * timeSec + perCellPhase)
 *
 * The global LFO drives the amplitude of the oscillation; per-cell phase
 * (from hashString) remains in the render formula unchanged.
 *
 * LFO: sine, rate = CYCLES_PER_LOOP (2), depth = pulseAmp default (0.4).
 * The depth encodes the legacy pulseAmp value so migrated compositions
 * render at the user's saved pulse amplitude.
 */
const DEFAULT_PULSE_AMP = 0.4; // legacy pulseAmp default
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 }],
    depths: [DEFAULT_PULSE_AMP],
  },
};

/**
 * Pulsing Dot Grid — Grid of breathing dots, each cell phased independently
 * via a per-cell hash. Motion-first low-GPU pattern: the primary visual IS the
 * breathing animation.
 *
 * Unified from the former animated-only `pulsing-dot-grid` pattern (pgen#2056,
 * Batch 3). The former `pulseAmp` slider is replaced by the modulatable
 * `pulsePhase` displacement; the default modulation preset preserves the
 * legacy breathing motion with depth = pulseAmp default (0.4).
 *
 * Render formula:
 *   radius = baseR * (1 + pulsePhase * sin(cellPhase))
 * At pulsePhase=0 → radius=baseR (static, all dots same size). The LFO drives
 * pulsePhase to ±DEFAULT_PULSE_AMP; per-cell `sin(cellPhase)` (hash-derived)
 * staggers the breathing so each dot crests at a different time.
 *
 * Note: the old formula `baseR*(1+pulseAmp*sin(timeRate*t+cellPhase))` had
 * per-cell phase ADDED to a global time argument. The new formula separates
 * the global LFO component from the per-cell stagger via multiplication:
 * the LFO amplitude IS the pulsePhase, and each cell modulates it by its own
 * sin(cellPhase). At pulsePhase=0 the pattern is byte-identical to a static
 * uniform dot grid.
 */
// scheme-mode: semantic — bg + per-cell hashed fg pool
export const pulsingDotGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pulsing Dot Grid',
  description: 'Grid of breathing dots, each cell phased independently — motion-first low-GPU pattern',
  paramDefs,
  defaultModulations,
  // Kept as a legacy hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note). Motion comes
  // from the default modulation preset, not from this metadata.
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pulsing-dot-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // User-touched sliders take precedence; for untouched sliders we use the
      // hash-derived values rather than the static slider default so different
      // patterns/seeds get visibly distinct breathing fields. Same delta as
      // halftone-pulse / marble-drift (the dispatcher passes rand:()=>0, so
      // randomizeDefaults isn't usable here).
      const userParams = options.params ?? {};
      const gridDensity = Object.hasOwn(userParams, 'gridDensity') // LINT-ALLOW: no-silent-slider-bypass intentional — hash-derived GPU_GRID_DENSITY gives seed-distinct breathing fields when slider is untouched
        ? getParam(options, paramDefs, 'gridDensity')
        : GPU_GRID_DENSITY;
      const baseR = Object.hasOwn(userParams, 'baseR') // LINT-ALLOW: no-silent-slider-bypass intentional — hash-derived GPU_BASE_R for untouched sliders
        ? getParam(options, paramDefs, 'baseR')
        : GPU_BASE_R;
      // Already-modulated pulse displacement (resolveModulatedParams ran host-side).
      // At neutral 0: shader sees u_pulsePhase=0 → radius = baseR → static dots.
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      // Pattern Granularity Refactor (pgen#2098): global zoom dropped. gridDensity
      // IS the granularity control now (relabelled slider, A-type).
      return {
        u_gridDensity: gridDensity,
        u_baseR: baseR,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    const palette = colorScheme.palette;
    const bg = getRole(colorScheme, 'bg');
    const [bgR, bgG, bgB] = hexToRgb(bg);
    const fgRgb: [number, number, number][] = palette.slice(1, 8).map((c) => hexToRgb(c));

    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `pulsePhase` is excluded automatically (symmetric motion-offset slider,
    // default 0) — this resolves to the same {gridDensity, baseR} set as
    // before (pgen#3592).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    // Granularity (pgen#2098): gridDensity is the granularity control (A-type
    // relabel); the former global zoom multiplier is dropped. Same contract as
    // the GPU path.
    const gridDensity = getParam(options, paramDefs, 'gridDensity');
    const baseR = getParam(options, paramDefs, 'baseR');
    // Read the already-resolved pulse displacement. At neutral 0: radius = baseR.
    // When modulated, this value is pre-resolved by the host §8 pre-pass.
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Cell layout: density × density cells filling the canvas. Cell sizes in
    // pixel space differ between axes on a non-square canvas (cellSizeX vs
    // cellSizeY), but the dot inside each cell is rendered as a true circle
    // by normalising distance with the SHORTER cell dimension. Fix for pgen#1362.
    const cellSizeX = width / gridDensity;
    const cellSizeY = height / gridDensity;
    const cellSizeMin = Math.min(cellSizeX, cellSizeY);

    // AA in cell-fraction units of the SHORTER cell dimension (~1.5 px AA).
    const aa = 1.5 / Math.max(cellSizeMin, 1);

    // Adaptive step — same trick as marble-drift to keep CLI render times sane.
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const sx = (x / width) * gridDensity;
        const sy = (y / height) * gridDensity;
        const cellX = Math.floor(sx);
        const cellY = Math.floor(sy);
        // Per-cell phase from hashString — deterministic per cell, no rand() advancement.
        // phase ∈ [0, 2π). sin(phase) ∈ [-1, 1] — staggered per cell.
        const cellPhase = (hashString(`${cellX},${cellY},phase`) / 0x1_0000_0000) * 2 * Math.PI;
        const colorIdx = Math.floor((hashString(`${cellX},${cellY},color`) / 0x1_0000_0000) * 7);
        const [fr, fg, fb] = fgRgb[colorIdx % fgRgb.length];

        // Unified render formula:
        //   radius = baseR * (1 + pulsePhase * sin(cellPhase))
        // At pulsePhase=0: radius = baseR (static — all dots same size).
        // When modulated: the LFO drives pulsePhase, sin(cellPhase) staggers
        // each cell's phase like the old formula.
        // Old formula: radius = baseR * (1 + pulseAmp * sin(timeRate*t + cellPhase))
        // = baseR * (1 + A * (cos(cellPhase)*sin(timeRate*t) + sin(cellPhase)*cos(timeRate*t)))
        // The unified formula uses pulsePhase as the amplitude-scaled sine value,
        // letting the per-cell sin(cellPhase) stagger the timing.
        const radius = baseR * (1 + pulsePhase * Math.sin(cellPhase));

        // Pixel-space offset from the cell centre, normalised by cellSizeMin.
        const cellCenterX = (cellX + 0.5) * cellSizeX;
        const cellCenterY = (cellY + 0.5) * cellSizeY;
        const fx = (x - cellCenterX) / cellSizeMin;
        const fy = (y - cellCenterY) / cellSizeMin;
        const dist = Math.sqrt(fx * fx + fy * fy);

        // smoothstep(edge0, edge1, x) → t·t·(3-2·t)
        let alpha: number;
        if (dist <= radius - aa) alpha = 1;
        else if (dist >= radius + aa) alpha = 0;
        else {
          const t = (dist - (radius - aa)) / (2 * aa);
          alpha = 1 - t * t * (3 - 2 * t);
        }

        const r = Math.round(bgR + (fr - bgR) * alpha);
        const g = Math.round(bgG + (fg - bgG) * alpha);
        const b = Math.round(bgB + (fb - bgB) * alpha);

        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
