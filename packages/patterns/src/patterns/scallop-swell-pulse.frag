// =============================================================================
//   scallop-swell-pulse — seigaiha scallop field whose rings swell and recede
//   GLSL Animated Patterns — waves-scallops batch (basic-148, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the ring pulse phase arrives via host-resolved u_pulse.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_pulse;         // host-resolved ring pulse phase -1..1
uniform float u_pulseAmp;      // ring threshold shift amount
uniform float u_ringCount;     // concentric arc ring count
uniform float u_fgIndex;       // fg index for scallop color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float rowIdx = floor(wpy / u_cellScale);
  float fracY = (wpy / u_cellScale) - rowIdx;
  float shift = mod(rowIdx, 2.0) * 0.5;

  float ux = (wpx / u_cellScale) + shift;
  float fracX = ux - floor(ux);
  float ddx = fracX - 0.5;
  float dist = sqrt(ddx * ddx + fracY * fracY);
  float ring = floor(dist * (u_ringCount * 2.0) + u_pulse * u_pulseAmp);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  float par = mod(ring, 2.0);
  if (par < 0.0) par += 2.0;
  int idx = (par < 0.5) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
