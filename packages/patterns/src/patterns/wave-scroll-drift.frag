// =============================================================================
//   wave-scroll-drift — horizontal sine-wave bands that drift sideways
//   GLSL Animated Patterns — waves-scallops batch (basic-148, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the drift offset arrives via host-resolved u_drift.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_drift;         // host-resolved horizontal drift phase -1..1
uniform float u_amplitude;     // wave amplitude 0.1..0.9
uniform float u_thickness;     // band thickness 0.2..0.8
uniform float u_fgIndex;       // fg index for wave color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter - u_drift * u_cellScale;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float phase = (wpx / u_cellScale) * 6.2831855;
  float wave = sin(phase) * u_amplitude;

  float shifted = (wpy / u_cellScale) - wave;
  float frac = shifted - floor(shifted);
  float dist = abs(frac - 0.5);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (dist < u_thickness * 0.5) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
