// =============================================================================
//   cross-scale-breathe — plus-cross grid whose cell size breathes (animated)
//   GLSL Animated Patterns — crosses-stars-icons batch (basic-150, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the breathing factor arrives via host-resolved u_breathe.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.
//   At u_breathe=0 the effective cell == u_cellScale, so the static branch is a
//   plain plus-cross grid identical to the CPU default render.

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_breathe;        // host-resolved breathe offset -1..1 (motion carrier)
uniform float u_breatheAmp;     // max relative scale change (fraction of cell)
uniform float u_armRatio;       // cross arm thickness as fraction of cell
uniform float u_fgIndex;        // fg index for the lit cross (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  // Effective cell scale pulses about its base by (1 + breathe*amp). Anchored
  // about the canvas center so the central cross stays put while cells breathe.
  float eff = u_cellScale * (1.0 + u_breathe * u_breatheAmp);
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / eff);
  vec2 f = wp / eff;
  vec2 local = abs(fract(f) - 0.5);
  float halfArm = u_armRatio * 0.5;

  bool inV = local.x <= halfArm;
  bool inH = local.y <= halfArm;
  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (inV || inH) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
