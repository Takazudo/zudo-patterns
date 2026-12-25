// =============================================================================
//   triangle-march-crawl — triangle rows that crawl diagonally
//   GLSL Animated Patterns — triangles-diamonds batch (basic-146, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the crawl phase arrives via host-resolved u_crawl.

uniform float u_cellScale;     // px per triangle width = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell
uniform float u_crawl;         // host-resolved crawl phase -1..1
uniform float u_fgIndex;       // fg index for triangle color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float triW = u_cellScale;
  float triH = triW * 0.8660254;

  float recenter = u_baseCellScale / u_cellScale;
  float crawlX = u_crawl * u_cellScale * 0.5;
  float crawlY = u_crawl * u_cellScale * 0.8660254;

  float wpx = (fragCoord.x - c.x) + c.x * recenter - crawlX;
  float wpy = (fragCoord.y - c.y) + c.y * recenter - crawlY;

  float col = floor(wpx / triW);
  float row = floor(wpy / triH);
  float localX = wpx - col * triW;
  float localY = wpy - row * triH;

  float threshold = (1.0 - localX / triW) * triH;
  float isUp = (localY < threshold) ? 1.0 : 0.0;
  float parity = mod(col + row, 2.0);
  if (parity < 0.0) parity += 2.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  float combined = mod(parity + isUp, 2.0);
  int idx = (combined < 0.5) ? 0 : litIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
