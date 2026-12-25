// =============================================================================
//   diamond-ripple-warp — diamond grid with radial ripple distortion
//   GLSL Animated Patterns — triangles-diamonds batch (basic-146, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the ripple phase arrives via host-resolved u_ripple.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell
uniform float u_ripple;        // host-resolved ripple phase -1..1
uniform float u_rippleAmp;     // ripple displacement amplitude
uniform float u_fgIndex;       // fg index for diamond color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float ripplePhase = u_ripple * 6.2832;

  vec2 delta = fragCoord - c;
  float dist = length(delta);
  float distNorm = dist / u_baseCellScale;
  float warpAngle = distNorm * 3.0 + ripplePhase;
  float warpAmt = u_rippleAmp * u_baseCellScale;
  vec2 warped = fragCoord + vec2(warpAmt * sin(warpAngle), warpAmt * cos(warpAngle));

  vec2 wp = (warped - c) + c * recenter;
  float du = (wp.x + wp.y) / u_cellScale;
  float dv = (wp.x - wp.y) / u_cellScale;
  float col = floor(du);
  float row = floor(dv);

  float parity = mod(col + row, 2.0);
  if (parity < 0.0) parity += 2.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (parity < 0.5) ? 0 : litIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
