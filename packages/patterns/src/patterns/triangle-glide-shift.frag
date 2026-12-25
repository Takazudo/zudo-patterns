// =============================================================================
//   triangle-glide-shift — equilateral triangle grid that glides horizontally
//   GLSL Animated Patterns — triangles-diamonds batch (basic-146, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the shift arrives via host-resolved u_shift.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;    // px per triangle width = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_shift;        // host-resolved horizontal glide phase -1..1
uniform float u_fgIndex;      // fg index for triangle color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float triW = u_cellScale;
  float triH = triW * 0.8660254; // sqrt(3)/2

  // Center-anchor + apply shift
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter - u_shift * u_cellScale;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float col = floor(wpx / triW);
  float row = floor(wpy / triH);
  float localX = wpx - col * triW;
  float localY = wpy - row * triH;

  float threshold = (1.0 - localX / triW) * triH;
  float isUp = (localY < threshold) ? 1.0 : 0.0;
  float parity = mod(col + row, 2.0);
  if (parity < 0.0) parity += 2.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (mod(parity + isUp, 2.0) < 0.5) ? 0 : litIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
