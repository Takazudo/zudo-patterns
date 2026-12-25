/**
 * petal-fall.ts — animated GLSL pattern: drifting falling petals.
 *
 * Scattered soft petals (small rotated ellipses) at hashed cells descend with
 * a gentle horizontal sway and rotation — like falling cherry blossoms. Petals
 * are colored from the palette over a soft background tint.
 *
 * Motion comes entirely from the modulatable phase param `fallPhase`. The host
 * (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms / generate,
 * so `fallPhase` already holds the per-frame value. The shader contains NO time
 * math (no u_timeSec) — see doc/.../animated-glsl-pattern-authoring.md §5.
 *
 * Seamless loop: the per-cell vertical position uses fract(...), so an integer
 * advance of fallPhase scrolls each petal a whole number of cell-heights and it
 * re-enters from the top — invisible seam (loopable:true).
 *
 * CPU/GPU parity: like flow-particles, this is a hashed-scatter pattern — the
 * CPU and GPU paths use independent hash functions, so the static frame
 * (fallPhase=0 / u_modActive==0.0) is STRUCTURALLY equivalent (same cell grid,
 * one petal per cell, same motion formula) but not pixel-for-pixel identical.
 * The u_modActive==0.0 branch still uses a hard petal edge (no AA) per §6 intent.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'petal-fall';

const TWO_PI = Math.PI * 2;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // Number of petal columns across the canvas (rows scale with aspect ratio).
  {
    type: 'slider',
    key: 'density',
    label: 'Density',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  // Petal radius as a fraction of cell size.
  {
    type: 'slider',
    key: 'petalSize',
    label: 'Petal Size',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Horizontal sway amplitude as a fraction of cell width.
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Fall phase, in cell-height units (NOT radians). Host pre-resolves modulation
  // into this value before calling buildUniforms / generate(). The shader
  // contains NO time math — it just reads u_fallPhase. Default MUST be 0
  // (neutral = static output matching generate()).
  //
  // The petal's vertical position is fract(hash + fallPhase), so an INTEGER
  // change in fallPhase leaves the static frame unchanged (full-cell scroll).
  // Sway/rotation use fallPhase*2π, also seamless at integer steps. The range
  // ±4 covers a few full cell-heights of manual scrubbing.
  {
    type: 'slider',
    key: 'fallPhase',
    label: 'Fall Phase',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 is neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Drives the downward fall. A sawtooth LFO at rate=1 ramps fallPhase linearly
 * over one loop period. The sawtooth is bipolar [-1, 1), so with depth 1.0
 * fallPhase sweeps a total span of 2.0 cell-heights per loop. Because per-cell
 * vertical position is taken modulo one cell-height (fract in shader / CPU) and
 * sway/rotation use fallPhase*2π, the wrap is value-seamless: the frame at
 * t=loopEnd matches t=0 (fract repeats every integer; 2π·integer is a no-op for
 * sin/cos). Integer rate + integer total span guarantee the invisible seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  fallPhase: {
    paramKey: 'fallPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1.0], // one cell-height of fall per loop
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared cell math (CPU mirror of the shader)
// ─────────────────────────────────────────────────────────────────────────────

/** Deterministic per-cell hash → two floats in [0,1), mirroring GLSL hash22. */
function hashCell(cx: number, cy: number, seed: number): [number, number] {
  // Cheap, stable 2D hash; values only need determinism + decorrelation, not
  // exact GLSL parity (CPU and GPU static frames are compared structurally,
  // not pixel-for-pixel, per the authoring guide test contract).
  const sx = Math.sin((cx * 127.1 + cy * 311.7 + seed * 13.13)) * 43758.5453;
  const sy = Math.sin((cx * 269.5 + cy * 183.3 + seed * 7.77)) * 24634.6345;
  return [sx - Math.floor(sx), sy - Math.floor(sy)];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — soft bg tint + per-petal color picks from fg pool
export const petalFall: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Petal Fall',
  description: 'Drifting petals descending with gentle sway and rotation — like falling cherry blossoms',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel cell scan with a rotated-ellipse SDF + soft AA and
  // trig sway/rotation per cell — more ALU than a plain disc, no fbm/loops.
  perfScore: {
    reference: { isolated_p75_ms: 3.0, composite_4_p75_ms: 6.0 },
    tier: 'medium',
  },

  // ── GPU module ───────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./petal-fall.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0.
      const granularity = getParam(options, paramDefs, 'granularity');
      const density = getParam(options, paramDefs, 'density');
      const petalSize = getParam(options, paramDefs, 'petalSize');
      const sway = getParam(options, paramDefs, 'sway');
      // Host already resolved modulation into fallPhase (no time math here).
      const fallPhase = getParam(options, paramDefs, 'fallPhase');

      // Granularity folded into the column count → more, smaller petals at
      // higher granularity. Mirrors generate().
      return {
        u_density: density * granularity, // columns across (granularity folded)
        u_petalSize: petalSize,
        u_sway: sway,
        u_fallPhase: fallPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. At fallPhase=0 (default/neutral) this is
  // the static-fallback frame the GPU u_modActive==0.0 branch structurally
  // mirrors (same cell grid + motion formula; independent hashes — not pixel-id).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity — scanned by the zoom-must-be-honoured lint in this body.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cols = Math.max(1, Math.round(getParam(options, paramDefs, 'density') * granularity));
    const petalSize = getParam(options, paramDefs, 'petalSize');
    const sway = getParam(options, paramDefs, 'sway');
    // Motion param: default 0 → static frame. Host pre-resolves when modulating.
    const fallPhase = getParam(options, paramDefs, 'fallPhase');

    // Square cells keyed off column width; rows derived from aspect ratio.
    const cellW = width / cols;
    const rows = Math.max(1, Math.ceil(height / cellW) + 1);
    const cellH = cellW;

    // Center the petal lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox: oxP, oy: oyP } = centeredGridOrigin(width, height, cellW);

    // Soft background: bg tinted slightly toward the first fg color.
    const [bgR, bgG, bgB] = hexToRgb(paletteAt(colorScheme, 0));
    const [tintR, tintG, tintB] = hexToRgb(paletteAt(colorScheme, 1));
    const softBg = `rgb(${Math.round(bgR * 0.9 + tintR * 0.1)},${Math.round(
      bgG * 0.9 + tintG * 0.1,
    )},${Math.round(bgB * 0.9 + tintB * 0.1)})`;
    ctx.fillStyle = softBg;
    ctx.fillRect(0, 0, width, height);

    const seed = options.rand() * 1000; // single draw — granularity excluded

    const petalRadius = petalSize * cellW;

    // Scan cells; each cell hosts one falling petal. We extend one row above the
    // top so a petal wrapping in from above appears partway down.
    for (let cy = -1; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        const [hx, hy] = hashCell(cx, cy, seed);

        // Per-cell vertical fall: base offset + fallPhase, wrapped to [0,1) so
        // the petal loops seamlessly through its cell band.
        const fallFrac = ((hy + fallPhase) % 1 + 1) % 1; // fract
        const baseY = cy * cellH + oyP + fallFrac * cellH;

        // Horizontal: cell origin (centered) + jitter + sinusoidal sway tied to fall.
        const swayPhase = hx * TWO_PI + fallPhase * TWO_PI;
        const baseX =
          cx * cellW + oxP + (0.5 + (hx - 0.5) * 0.4) * cellW + Math.sin(swayPhase) * sway * cellW;

        // Per-petal rotation advances with the fall for a tumbling look.
        const rot = hx * TWO_PI + fallPhase * TWO_PI;

        // Per-petal palette color from the 7-color fg pool.
        const colorIdx = Math.floor(hx * 7) + 1;
        const [r, g, b] = hexToRgb(paletteAt(colorScheme, colorIdx));

        // Draw a soft rotated ellipse (petal). Ellipse: rx = radius, ry = 0.6*radius.
        ctx.save();
        ctx.translate(baseX, baseY);
        ctx.rotate(rot);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.beginPath();
        ctx.ellipse(0, 0, petalRadius, petalRadius * 0.6, 0, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }
    }
  },
};
