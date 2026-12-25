// =============================================================================
//   check-scale-breathe — checkerboard whose cell size breathes (animated)
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the breathing factor arrives via host-resolved u_breathe.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.
//   At u_breathe=0 the effective cell == u_cellScale, so the static branch is a
//   plain checkerboard identical to the CPU default render.

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_breathe;        // host-resolved breathe offset -1..1 (motion carrier)
uniform float u_breatheAmp;     // max relative scale change (fraction of cell)
uniform float u_fgIndex;        // fg index for the lit checks (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  // Effective cell scale pulses about its base by (1 + breathe*amp). Anchored
  // about the canvas center so the central check stays put while cells breathe.
  float eff = u_cellScale * (1.0 + u_breathe * u_breatheAmp);
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / eff);
  vec2 cell = floor(wp / eff);

  float parity = mod(cell.x + cell.y, 2.0);

  int idx = (parity < 0.5) ? 0 : clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
