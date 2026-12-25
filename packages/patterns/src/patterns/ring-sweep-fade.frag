// =============================================================================
//   ring-sweep-fade — center rings crossed by a vertical sweep highlight
//   GLSL Animated Patterns — circles-rings batch (basic-149, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the sweep phase arrives via host-resolved u_sweep.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_sweep;       // host-resolved sweep phase -1..1
uniform float u_sweepWidth;  // half-width of the sweep highlight band (0..1)
uniform float u_fgIndex;     // base ring color (0..6)
uniform float u_fgIndex2;    // sweep highlight color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float invW = 1.0 / max(1.0, u_resolution.x);
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float dist = sqrt(dx * dx + dy * dy);
  float ring = floor(dist / u_cellScale);

  float par = mod(ring, 2.0);
  if (par < 0.0) par += 2.0;
  bool baseLit = (par < 0.5);

  float sweepPos = u_sweep * 0.5 + 0.5;
  float nx = fragCoord.x * invW;
  bool inSweep = (abs(nx - sweepPos) < u_sweepWidth);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int hiIdx = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);
  int idx = baseLit ? (inSweep ? hiIdx : litIdx) : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
