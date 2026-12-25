// =============================================================================
//   wave-gleam-shimmer — wave bands crossed by a diagonal gleam
//   GLSL Animated Patterns — waves-scallops batch (basic-148, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the gleam position arrives via host-resolved u_gleam.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_gleam;         // host-resolved diagonal gleam phase -1..1
uniform float u_gleamWidth;    // gleam band half-width
uniform float u_amplitude;     // wave amplitude 0.1..0.9
uniform float u_fgIndex;       // fg index for wave color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float phase = (wpx / u_cellScale) * 6.2831855;
  float wave = sin(phase) * u_amplitude;
  float shifted = (wpy / u_cellScale) - wave;
  float frac = shifted - floor(shifted);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int gleamIdx = clamp(int(u_fgIndex) + 2, 0, PALETTE_SIZE - 1);
  int idx = (frac < 0.5) ? litIdx : 0;

  float diag = max(u_resolution.x, u_resolution.y);
  float gleamPos = u_gleam * 0.5 + 0.5;
  float dpos = ((fragCoord.x + fragCoord.y) / diag) - gleamPos;
  if (idx != 0 && abs(dpos) < u_gleamWidth) idx = gleamIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
