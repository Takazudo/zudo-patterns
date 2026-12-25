// =============================================================================
//   cross-gleam-shimmer — plus-cross grid with a diagonal gleam band
//   GLSL Animated Patterns — crosses-stars-icons batch (basic-150, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the gleam slide arrives via host-resolved u_gleam.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_gleam;          // host-resolved gleam phase -1..1 (motion carrier)
uniform float u_armRatio;       // cross arm thickness as fraction of cell
uniform float u_bandWidth;      // diagonal gleam band width (0..1)
uniform float u_fgIndex;        // base cross fg index (0..5)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  vec2 f = wp / u_cellScale;
  vec2 local = abs(fract(f) - 0.5);
  float halfArm = u_armRatio * 0.5;
  bool inCross = (local.x <= halfArm) || (local.y <= halfArm);

  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 n = fragCoord / minDim;
  float diag = (n.x + n.y) * 0.5 + u_gleam;
  float wrap = abs(fract(diag) - 0.5);
  bool inBand = wrap < (u_bandWidth * 0.5);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int gleamIdx = clamp(int(u_fgIndex) + 2, 0, PALETTE_SIZE - 1);
  int idx = 0;
  if (inCross) idx = inBand ? gleamIdx : litIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
