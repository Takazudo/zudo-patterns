// =============================================================================
//   wave-grid — GPU port of packages/patterns/src/patterns/wave-grid.ts
// =============================================================================
//
//   Dot-grid heightfield. The canvas is tiled into square cells; each cell holds
//   one fg dot whose radius pulses with a ripple travelling out from the centre:
//     r = base * (0.5 + 0.5 * sin(phase - dist(node, center) * k))
//   As `phase` sweeps 0→2π the ring of large dots expands smoothly, and because
//   the modulation is a pure sin of phase the loop is seamless. fg dots over bg.
//
//   The loader prepends the standard lib chunks; this file references their
//   names directly (paletteRGB, patternFragCoord, ...).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (cellSize) read their DEFAULT on the GPU,
//        whereas the CPU path seed-randomizes them. Per-seed variety on the GPU
//        comes from u_seed (added into the ripple phase, mirroring seedPhase).

uniform float u_cellSize;       // grid cell size multiplier
uniform float u_dotMax;         // max dot radius as fraction of half-cell [0..1]
uniform float u_rippleK;        // spatial frequency of the travelling ripple
uniform float u_phase;          // already-modulated motion phase (neutral = 0)
uniform float u_granularity;    // zoom knob; larger = coarser

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 c = u_resolution * 0.5;

  float minDim = min(u_resolution.x, u_resolution.y);
  // cell side in px; granularity scales the grid coarseness.
  float cell = max(4.0, u_cellSize * minDim * 0.06 * u_granularity);
  float seedPhase = u_seed * TWO_PI;

  // Center the dot lattice so granularity scales symmetrically from the canvas
  // center (offset vanishes at granularity=1 — identity-at-1).
  // ox = cx - round(cx/cell)*cell, same formula as centeredGridOrigin().
  vec2 o = c - round(c / cell) * cell;

  // Which cell are we in, and where is its centre?
  vec2 cellId = floor((fragCoord - o) / cell);
  vec2 cellCenter = cellId * cell + o + cell * 0.5;

  // Ripple radius travels out from canvas centre.
  float dc = length(cellCenter - c);
  float pulse = 0.5 + 0.5 * sin(u_phase + seedPhase - dc * u_rippleK);
  float r = (u_dotMax * cell * 0.5) * pulse;

  float dist = length(fragCoord - cellCenter);
  // 1px-ish soft edge to avoid harsh aliasing.
  float aa = max(1.0, cell * 0.02);
  float coverage = 1.0 - smoothstep(r - aa, r + aa, dist);

  vec3 bg = paletteRGB(0);
  // fg colour chosen per-cell so adjacent rings read as distinct colours.
  int ci = int(mod(cellId.x + cellId.y, 7.0));
  vec3 fg = paletteRGB(1 + ci);

  outColor = vec4(mix(bg, fg, coverage), 1.0);
}
