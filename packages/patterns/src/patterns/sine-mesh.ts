/**
 * sine-mesh.ts — animated GLSL pattern (GLSL Animated Patterns epic pgen#2522, Wave 4 / pgen#2539)
 *
 * Pattern: sine-mesh — vibrating wireframe net
 *   A wireframe grid (thin horizontal + vertical lines) whose line positions are
 *   displaced by layered sine waves, so the net appears to vibrate and undulate
 *   in 2D like a plucked mesh. Lines from the palette over a dark background.
 *
 *   Motion comes from a modulatable phase param `dispPhase` (default 0) driven by
 *   a `defaultModulations` LFO (~4s seamless loop) — travels the displacement
 *   waves along the mesh. The shader contains NO time math (reads u_dispPhase).
 *
 * Contract reference: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'sine-mesh';

// Base grid spacing in pixels (before granularity fold). Higher granularity →
// more cells (narrower spacing). Shared by generate() and buildUniforms().
const BASE_CELL_PX = 64;
// Displacement amplitude in pixels — how far lines vibrate from their rest grid.
const DISP_AMP_PX = 14;
// Line half-thickness in pixels (full line ≈ 2× this).
const LINE_HALF_PX = 1.1;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase that travels the displacement waves across the mesh. Host pre-resolves
  // modulation into this value before calling buildUniforms / generate(). The
  // shader contains NO time math — it just reads u_dispPhase.
  // Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'dispPhase',
    label: 'Displacement Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // Displacement amplitude scale — how violently the mesh vibrates.
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Amplitude',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob. Default 1 ⇒ byte-identical to the BASE_CELL_PX grid.
  // Excluded from seed-randomization (ZERO rand() draws).
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Default modulation preset driving the displacement-phase motion.
 *
 * A sine LFO at rate=1 sweeps dispPhase over [-2π, +2π] across one 4s loop.
 * Because all displacement terms are 2π-periodic in dispPhase, rate=1 guarantees
 * the LFO returns to its start value at the loop boundary — the seam is
 * invisible, satisfying `loopable: true`.
 */
const defaultModulations: Record<string, ParamModulation> = {
  dispPhase: {
    paramKey: 'dispPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full cycle depth
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared displacement math — keeps generate() and the shader in lockstep.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Horizontal displacement applied to a vertical-line position at a given y.
 * Layered sines travelling along y, phase-shifted by dispPhase.
 */
function dispX(y: number, cell: number, amp: number, phase: number): number {
  return (
    amp *
    (Math.sin(y / cell + phase) * 0.6 +
      Math.sin(y / (cell * 0.5) - phase * 1.3) * 0.4)
  );
}

/**
 * Vertical displacement applied to a horizontal-line position at a given x.
 * Layered sines travelling along x, phase-shifted by dispPhase.
 */
function dispY(x: number, cell: number, amp: number, phase: number): number {
  return (
    amp *
    (Math.sin(x / cell - phase) * 0.6 +
      Math.sin(x / (cell * 0.5) + phase * 1.3) * 0.4)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — vertical/horizontal lines pick from palette[1..7]
export const sineMesh: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sine Mesh',
  description: 'A wireframe net whose lines vibrate and undulate via layered sine waves',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': sine waves + grid math, simple per-pixel arithmetic, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  // ── GPU module ──────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./sine-mesh.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().

      // ── Granularity ──────────────────────────────────────────────────────────
      // Read and fold granularity — higher granularity → smaller cells (more lines).
      const granularity = getParam(options, paramDefs, 'granularity');
      const cell = BASE_CELL_PX / granularity;

      const amplitude = getParam(options, paramDefs, 'amplitude');

      // ── Motion param ─────────────────────────────────────────────────────────
      // Host (use-gpu-canvas) already ran resolveModulatedParams, so dispPhase
      // holds the per-frame value. Shader contains no time math.
      const dispPhase = getParam(options, paramDefs, 'dispPhase');

      // Compute center-root phase offsets — mirrors centeredGridOrigin in generate().
      // The GPU needs the canvas size from u_resolution, but we have it here from options.
      // Pass as uniforms so the shader applies the same centering as the CPU path.
      const { ox: cOx, oy: cOy } = centeredGridOrigin(options.width, options.height, cell);

      // Uniform list — same order as 'uniform float …' in sine-mesh.frag.
      return {
        u_cell: cell, // grid spacing in px (granularity folded here)
        u_dispAmp: DISP_AMP_PX * amplitude, // displacement amplitude in px
        u_lineHalf: LINE_HALF_PX, // line half-thickness in px
        u_dispPhase: dispPhase, // already-resolved phase
        u_ox: cOx, // X grid phase offset (center-root, §"Granularity Root Point")
        u_oy: cOy, // Y grid phase offset
      };
    },
  },

  // ── CPU generate() ────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (dispPhase=0) must
  // match the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // ── Granularity ────────────────────────────────────────────────────────────
    // Lint (zoom-must-be-honoured) scans this body for 'granularity'. Apply the
    // same fold as buildUniforms: higher granularity → smaller cells (more lines).
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL_PX / granularity;

    const amplitude = getParam(options, paramDefs, 'amplitude');
    const dispAmp = DISP_AMP_PX * amplitude;
    const lineHalf = LINE_HALF_PX;

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    const dispPhase = getParam(options, paramDefs, 'dispPhase');

    // Background fill — palette[0] directly (matches the shader's paletteRGB(0)
    // so the GPU u_modActive==0.0 branch is byte-identical; do NOT use getRole,
    // which can diverge when a scheme sets semantic.bg).
    const [br, bgG, bb] = hexToRgb(paletteAt(colorScheme, 0));

    // Pre-parse foreground palette colors (palette[1..7]).
    const fgCount = 7;
    const fg: [number, number, number][] = [];
    for (let i = 0; i < fgCount; i++) {
      fg.push(hexToRgb(paletteAt(colorScheme, i + 1)));
    }

    // Anchor the sine-mesh grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    // Apply phase offsets so the grid boundary nearest the canvas center stays put as granularity changes.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // dispX depends only on y, dispY only on x — precompute per-row / per-column
    // so the inner loop does no sin() work (CPU/GPU parity is preserved: the same
    // values are computed, just hoisted out of the per-pixel loop).
    const dispYByX = new Float64Array(width);
    for (let x = 0; x < width; x++) {
      dispYByX[x] = dispY(x - ox, cell, dispAmp, dispPhase);
    }

    for (let y = 0; y < height; y++) {
      const dxRow = dispX(y - oy, cell, dispAmp, dispPhase);
      for (let x = 0; x < width; x++) {
        // Distance to the nearest displaced vertical line.
        // A vertical line at rest-x = k*cell is displaced by dispX(y).
        const vx = (x - ox) - dxRow;
        const vNearest = Math.round(vx / cell);
        const vDist = Math.abs(vx - vNearest * cell);

        // Distance to the nearest displaced horizontal line.
        const hy = (y - oy) - dispYByX[x];
        const hNearest = Math.round(hy / cell);
        const hDist = Math.abs(hy - hNearest * cell);

        const onV = vDist <= lineHalf;
        const onH = hDist <= lineHalf;

        const idx = (y * width + x) * 4;
        if (onV || onH) {
          // Color the line by which grid index it belongs to (cyclic palette).
          // Vertical lines take precedence where both overlap (mesh joints).
          const lineIdx = onV ? vNearest : hNearest;
          const bucket = ((lineIdx % fgCount) + fgCount) % fgCount;
          const [r, g, b] = fg[bucket];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
        } else {
          data[idx] = br;
          data[idx + 1] = bgG;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
