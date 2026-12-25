// =============================================================================
//   dot-wave-sweep — travelling band swells the dots it crosses (animated)
//   Dots & Spots family, batch basic-143 (epic pgen#2934)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_sweepPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same grid origin, same floor() cell indices, same direction
//   projection, same hard 4-level radius quantize, same circle test, same color.

uniform float u_cell;        // cell size px (BASE_CELL / granularity)
uniform float u_sweepFreq;   // sweep spatial frequency
uniform vec2  u_sweepDir;    // sweep direction unit vector
uniform float u_dotMax;      // max dot radius / half-cell
uniform float u_sweepPhase;  // host-resolved sweep phase (radians)
uniform vec2  u_gridOrigin;  // canvas-center grid anchor (granularity root)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 lp = fragCoord - u_gridOrigin;

  float ci = floor(lp.x / u_cell);
  float ri = floor(lp.y / u_cell);

  float halfCell = u_cell * 0.5;
  float maxR = halfCell * u_dotMax;

  float cx = ci * u_cell + halfCell;
  float cy = ri * u_cell + halfCell;

  // Project the dot center onto the sweep direction.
  float proj = (cx + u_gridOrigin.x) * u_sweepDir.x + (cy + u_gridOrigin.y) * u_sweepDir.y;
  float waveRaw = 0.5 + 0.5 * cos(proj * u_sweepFreq - u_sweepPhase);

  vec2 d = lp - vec2(cx, cy);

  int colorIdx = int(mod(mod(ci + ri * 4.0, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: static branch hard-quantizes the dot radius into 4 levels
  // (byte-matches CPU). Modulated branch uses the smooth radius for a softer
  // sweep.
  float dotR;
  if (u_modActive == 0.0) {
    float level = min(3.0, floor(waveRaw * 4.0));
    dotR = maxR * (0.25 + 0.25 * level);
  } else {
    dotR = maxR * (0.25 + 0.75 * waveRaw);
  }

  bool inside = dot(d, d) <= dotR * dotR;
  vec3 rgb = inside ? paletteRGB(colorIdx) : bg;

  outColor = vec4(rgb, 1.0);
}
