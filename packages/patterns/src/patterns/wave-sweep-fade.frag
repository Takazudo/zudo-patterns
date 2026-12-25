// =============================================================================
//   wave-sweep-fade — wave bands crossed by a vertical sweep highlight
//   GLSL Animated Patterns — waves-scallops batch (basic-148, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the sweep phase arrives via host-resolved u_sweep.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_sweep;         // host-resolved sweep phase -1..1
uniform float u_amplitude;     // wave amplitude 0.1..0.9
uniform float u_thickness;     // band thickness 0.2..0.8
uniform float u_fgIndex;       // base wave color (0..6)
uniform float u_fgIndex2;      // sweep highlight color (0..6)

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
  float dist = abs(frac - 0.5);

  float sweepPos = u_sweep * 0.5 + 0.5;
  float nx = fragCoord.x / u_resolution.x;
  float inSweep = (abs(nx - sweepPos) < 0.18) ? 1.0 : 0.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int hiIdx = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);

  int idx;
  if (dist < u_thickness * 0.5) {
    idx = (inSweep > 0.5) ? hiIdx : litIdx;
  } else {
    idx = 0;
  }

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
