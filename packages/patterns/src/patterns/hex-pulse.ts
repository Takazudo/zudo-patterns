/**
 * hex-pulse — travelling hex-grid wave (GLSL Animated Patterns epic pgen#2522, Wave 4 / pgen#2537)
 *
 * A clean honeycomb of hexagonal cells. A travelling brightness/scale wave
 * ripples across the grid: each hex cell brightens and grows as the wave front
 * (phase by cell-center · direction) passes over it, like a ripple of lighting
 * hexes. Cells are colored from the palette. Motion comes entirely from the
 * host-resolved `wavePhase` param — the shader contains NO time math.
 *
 * Contract (animated-glsl-pattern-authoring.md):
 *   - gpu module (programName === name, buildUniforms reads granularity + phase)
 *   - animatable + perfScore (tier 'low' — grid math, no loops, no fbm)
 *   - paramDefs: modulatable phase slider `wavePhase` (default 0) + B-type granularity
 *   - defaultModulations: LFO on `wavePhase` (~4s seamless loop, integer rate)
 *   - CPU generate() byte-matches GPU u_modActive==0.0 via hard bucketing
 *   - field is seed-independent on both paths (byte-match), granularity in both
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'hex-pulse';

// Base hex circumradius in pixels at granularity=1. granularity divides this,
// so higher granularity → smaller hexes → more cells.
const BASE_HEX_RADIUS = 48;

// Number of discrete brightness buckets the wave is quantized into. Matched
// exactly between CPU generate() and the GPU u_modActive==0.0 static branch.
const WAVE_LEVELS = 6;

// Wave spatial frequency: radians of wave phase per pixel along the direction.
const WAVE_FREQ = 0.012;

// Travel direction of the wave front (normalized). Phase advances along this.
const DIR_X = 0.8;
const DIR_Y = 0.6;

const PALETTE_SIZE = 8;

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase of the travelling wave (radians). The host (use-gpu-canvas) runs
  // resolveModulatedParams before buildUniforms / generate(), so this already
  // holds the per-frame value. The shader contains NO time math.
  // Default MUST be 0 (neutral = static output, byte-matches the GPU static branch).
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -6.2832, // -2π
    max: 6.2832, //  2π
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 ⇒ BASE_HEX_RADIUS hexes.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A sine LFO at rate=1 sweeps wavePhase over [-2π, +2π]. Integer rate guarantees
 * the LFO returns to its start value at the loop boundary (loopable: true). Since
 * the wave uses cos(... - wavePhase), a full ±2π sweep moves the ripple smoothly
 * across the grid and back, seamlessly at the 4s seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI], // one full cycle depth
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared hex math (CPU side; mirrors the GLSL in hex-pulse.frag)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pointy-top hex grid. Given a pixel and the hex circumradius, return the
 * center pixel of the hex cell that contains the pixel. Uses the standard
 * axial round on the two candidate rows then picks the nearer center.
 *
 * This is the CPU twin of hexCenter() in the .frag — kept identical so the
 * static (wavePhase=0) output byte-matches the GPU u_modActive==0.0 branch.
 */
function hexCenter(px: number, py: number, radius: number): [number, number] {
  // Pointy-top spacing: horizontal step = sqrt(3)*r, vertical step = 1.5*r.
  const w = Math.sqrt(3) * radius;
  const h = 1.5 * radius;

  // Two candidate row parities; evaluate both and take the closest center.
  let bestX = 0;
  let bestY = 0;
  let bestD = Infinity;
  for (let dr = 0; dr <= 1; dr++) {
    const row = Math.floor(py / h + 0.5) - dr;
    const cy = row * h;
    // Odd rows are offset by half a column. Use a floored modulo (mirrors the
    // GLSL `mod(row, 2.0)`) so the parity matches for negative rows too —
    // patternFragCoord() can yield negative pixel coords under transforms.
    const parity = row - Math.floor(row / 2) * 2; // floored mod 2 ∈ {0,1}
    const xOff = parity === 0 ? 0 : w * 0.5;
    const col = Math.floor((px - xOff) / w + 0.5);
    const cx = col * w + xOff;
    const dx = px - cx;
    const dy = py - cy;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      bestX = cx;
      bestY = cy;
    }
  }
  return [bestX, bestY];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: indexed — cells pick palette[1..7]; bg = palette[0]
export const hexPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Hex Pulse',
  description:
    'Honeycomb hex grid with a travelling brightness wave rippling across the cells',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': hex grid math + a cosine, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./hex-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      // Already-resolved per-frame phase (resolveModulatedParams ran host-side).
      const wavePhase = getParam(options, paramDefs, 'wavePhase');

      const hexRadius = BASE_HEX_RADIUS / granularity;
      // Granularity Root Point — anchor the hex lattice about the canvas CENTER
      // (see pattern-spec §"Granularity Root Point"). The pixel-space lattice has
      // X-pitch sqrt(3)*r and Y-pitch 1.5*r; centeredGridOrigin returns the per-axis
      // phase that slides the lattice line nearest the center onto it. Computed JS-side
      // here AND in generate() so both twins use byte-identical floats; the .frag
      // subtracts u_hexOrigin from fragCoord before the hex math. At granularity=1
      // the offset is the same on both render paths (identity-at-1).
      const latW = Math.sqrt(3) * hexRadius;
      const latH = 1.5 * hexRadius;
      const { ox } = centeredGridOrigin(options.width, options.height, latW);
      const { oy } = centeredGridOrigin(options.width, options.height, latH);

      // Uniform list — keep in same order as 'uniform float …' in the .frag.
      return {
        u_hexRadius: hexRadius, // granularity folded here
        u_waveFreq: WAVE_FREQ,
        u_waveLevels: WAVE_LEVELS,
        u_waveDir: [DIR_X, DIR_Y],
        u_wavePhase: wavePhase, // already-resolved phase
        u_hexOrigin: [ox, oy], // canvas-center anchor (granularity root point)
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even with gpu present. The static output (wavePhase=0) must match
  // the GPU u_modActive==0.0 branch pixel-for-pixel. The field is seed-independent.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for 'granularity'). Higher → smaller hexes.
    const granularity = getParam(options, paramDefs, 'granularity');
    const hexRadius = BASE_HEX_RADIUS / granularity;

    // Motion param: read straight from params (default 0 = static). Host pre-pass
    // resolves modulation into this value before generate() is called.
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    // Pre-parse palette colors.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const w = Math.sqrt(3) * hexRadius;
    const h = 1.5 * hexRadius;

    // Granularity Root Point — anchor the hex lattice about the canvas CENTER (mirrors
    // u_hexOrigin in hex-pulse.frag float-for-float). centeredGridOrigin gives the per-axis
    // phase that slides the lattice line nearest center onto it; we sample the hex math in
    // the shifted (lattice) frame (x−ox, y−oy). dist uses (lx−cx) so the shift cancels;
    // proj/color use the lattice center. At granularity=1 ox/oy are identical across the
    // default and explicit-granularity-1 renders (identity-at-1).
    const { ox } = centeredGridOrigin(width, height, w);
    const { oy } = centeredGridOrigin(width, height, h);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const lx = x - ox;
        const ly = y - oy;
        const [cx, cy] = hexCenter(lx, ly, hexRadius);

        // Distance from the hex center, normalized by the radius. The clean
        // honeycomb gap: pixels near the cell edge fall back to background.
        const dx = lx - cx;
        const dy = ly - cy;
        const dist = Math.sqrt(dx * dx + dy * dy) / hexRadius;

        // Travelling wave: phase along the direction at the cell center.
        const proj = cx * DIR_X + cy * DIR_Y;
        // cos in [-1,1] → [0,1].
        const waveRaw = 0.5 + 0.5 * Math.cos(proj * WAVE_FREQ - wavePhase);
        // Hard-bucket the wave into WAVE_LEVELS — matches the GPU static branch.
        const level = Math.min(WAVE_LEVELS - 1, Math.floor(waveRaw * WAVE_LEVELS));
        const bright = (level + 1) / WAVE_LEVELS; // (0,1]

        // Cell-stable color index from integer cell coords (seed-independent).
        // Use floor(x + 0.5) (not Math.round) to mirror the GLSL `floor(.. + 0.5)`
        // exactly — they diverge at negative half-integers, which transforms can hit.
        const ci = Math.floor(cx / w + 0.5);
        const ri = Math.floor(cy / h + 0.5);
        const colorIdx = ((((ri * 7 + ci * 3) % 7) + 7) % 7) + 1; // 1..7

        // Wave-scaled hex fill: the lit hex grows; the cell radius the fill
        // covers scales with brightness. Edge AA-free hard threshold for
        // byte-stability (no smoothstep in the static path).
        const fillRadius = 0.55 + 0.42 * bright; // in radius units [0.55,0.97]

        let r: number;
        let g: number;
        let b: number;
        if (dist <= fillRadius) {
          const [fr, fg, fb] = colors[colorIdx];
          r = Math.round(fr * bright + bg[0] * (1 - bright));
          g = Math.round(fg * bright + bg[1] * (1 - bright));
          b = Math.round(fb * bright + bg[2] * (1 - bright));
        } else {
          r = bg[0];
          g = bg[1];
          b = bg[2];
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
