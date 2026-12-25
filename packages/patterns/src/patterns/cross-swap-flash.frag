// =============================================================================
//   cross-swap-flash — plus-cross grid whose parity sets flash on/off
//   GLSL Animated Patterns — crosses-stars-icons batch (basic-150, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the flash arrives via host-resolved u_flash.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_flash;          // host-resolved flash phase -1..1 (motion carrier)
uniform float u_armRatio;       // cross arm thickness as fraction of cell
uniform float u_fgIndex;        // fg index for the lit cross (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  vec2 f = wp / u_cellScale;
  vec2 cellId = floor(f);
  vec2 local = abs(fract(f) - 0.5);
  float halfArm = u_armRatio * 0.5;
  bool inCross = (local.x <= halfArm) || (local.y <= halfArm);

  float flashFlag = (u_flash >= 0.0) ? 0.0 : 1.0;
  float parity = mod(cellId.x + cellId.y, 2.0);
  if (parity < 0.0) parity += 2.0;
  bool lit = inCross && (mod(parity + flashFlag, 2.0) < 0.5);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = lit ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
