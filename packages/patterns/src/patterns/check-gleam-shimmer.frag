// =============================================================================
//   check-gleam-shimmer — checkerboard with a diagonal gleam sweeping across
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the gleam sweeps via host-resolved u_sweep.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.
//   In the static branch the gleam is pinned (sweep default 0) and applied
//   identically on both paths, so default render byte-matches.

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_sweep;          // host-resolved gleam position 0..1 (motion carrier)
uniform float u_gleam;          // gleam strength (max brightness boost)
uniform float u_fgIndex;        // fg index for the lit checks (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  vec2 cell = floor(wp / u_cellScale);
  float parity = mod(cell.x + cell.y, 2.0);

  // Diagonal screen coordinate 0..1 for the travelling highlight band.
  float diag = (fragCoord.x + fragCoord.y) / (u_resolution.x + u_resolution.y);
  // Distance from the moving gleam center; a narrow band brightens checks.
  float d = abs(fract(diag - u_sweep + 0.5) - 0.5);
  float gleam = u_gleam * smoothstep(0.12, 0.0, d);

  int idx = (parity < 0.5) ? 0 : clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(idx);
  vec3 rgb = min(base * (1.0 + gleam), vec3(1.0));

  // Static and animated branches are identical — the gleam is a deterministic
  // function of u_sweep, applied the same way on both, so parity holds.
  if (u_modActive == 0.0) {
    rgb = min(base * (1.0 + gleam), vec3(1.0));
  }

  outColor = vec4(rgb, 1.0);
}
