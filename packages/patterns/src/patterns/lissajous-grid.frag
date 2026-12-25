// =============================================================================
//   lissajous-grid — GPU port of patterns/lissajous-grid.ts
// =============================================================================
//
//   A grid of square cells; in each cell a dot orbits a Lissajous path
//   vec2(cos(a*phase + px), sin(b*phase + py)). The dot is drawn by a
//   smoothstep on the distance to its current position. Per-cell colour is
//   chosen from a hash of the cell index. Motion enters ONLY through u_phase
//   inside cos()/sin(), so when phase sweeps 0 → 2π the orbit closes and the
//   loop is seamless (a, b are integer frequencies).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (cellSize) read their DEFAULT on the GPU;
//        the CPU path seed-randomizes them. Per-seed variety on the GPU comes
//        from u_seed (per-cell phase offset + colour). Same delta as plasma.

uniform float u_cellSize;      // grid cell size in pixels [24..120]
uniform float u_freqA;         // Lissajous x frequency (integer-ish) [1..5]
uniform float u_freqB;         // Lissajous y frequency (integer-ish) [1..5]
uniform float u_dotSize;       // dot radius as fraction of cell [0.05..0.4]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = bigger cells
// Note: grid-phase centering in main() uses only the folded cell size; no
// separate base-scale uniform is needed for grid-loop centering.

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec3 col = paletteRGB(0); // background

  float cell = u_cellSize * u_granularity;

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Naively `cellId = floor(fragCoord / cell)` pins cell (0,0) to the top-left
  // corner, so growing granularity (enlarging cell) zooms out of the corner.
  // Anchor the grid so the nearest cell boundary to the canvas center lands on
  // it: compute the grid-phase offset o and apply it before dividing.
  // Identity-at-1: render(default granularity=1) and render({granularity:1})
  // both use the same cell size → same offset o, so the render is identical.
  // MUST mirror centeredGridOrigin() in generators/_setup.ts.
  vec2 c = u_resolution * 0.5;                     // canvas center in px
  vec2 o = c - round(c / cell) * cell;              // grid-phase offset

  // Cell index this fragment falls in.
  vec2 cellId = floor((fragCoord + o) / cell);
  // Local position inside the cell, normalized to [-1, 1].
  vec2 local = (fract((fragCoord + o) / cell) - 0.5) * 2.0;

  // Per-cell phase offset + colour seed.
  vec2 h = hash22(cellId + u_seed * 101.7);
  float px = h.x * TWO_PI;
  float py = h.y * TWO_PI;

  // Round frequencies so the orbit closes over one 2π sweep -> seamless loop.
  float a = floor(u_freqA + 0.5);
  float b = floor(u_freqB + 0.5);

  // Dot position on the Lissajous path, in normalized cell space, padded so it
  // stays inside the cell.
  float pad = 1.0 - u_dotSize - 0.1;
  vec2 dotPos = vec2(cos(a * u_phase + px), sin(b * u_phase + py)) * pad;

  float dist = length(local - dotPos);
  float dot = smoothstep(u_dotSize, u_dotSize * 0.5, dist);

  // Per-cell fg colour from hash.
  int ci = 1 + int(floor(hash21(cellId + u_seed * 33.0) * 7.0)) % 7;
  vec3 dotCol = paletteRGB(ci);

  col = mix(col, dotCol, dot);

  outColor = vec4(col, 1.0);
}
