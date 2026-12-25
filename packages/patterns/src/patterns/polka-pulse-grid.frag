// =============================================================================
//   polka-pulse-grid — polka dots pulsing in brightness in a wave (animated)
//   Dots & Spots family, batch basic-143 (epic pgen#2934)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same grid origin, same floor() cell indices, same hard 4-level
//   brightness quantize, same circle test, same per-cell color index.

uniform float u_cell;        // cell size px (BASE_CELL / granularity)
uniform float u_waveFreq;    // pulse wave spatial frequency
uniform float u_dotSize;     // dot radius / half-cell
uniform float u_pulsePhase;  // host-resolved pulse phase (radians)
uniform vec2  u_gridOrigin;  // canvas-center grid anchor (granularity root)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 lp = fragCoord - u_gridOrigin;

  float ci = floor(lp.x / u_cell);
  float ri = floor(lp.y / u_cell);

  float halfCell = u_cell * 0.5;
  float dotR = halfCell * u_dotSize;

  float cx = ci * u_cell + halfCell;
  float cy = ri * u_cell + halfCell;

  vec2 d = lp - vec2(cx, cy);
  bool inside = dot(d, d) <= dotR * dotR;

  float proj = cx + cy;
  float waveRaw = 0.5 + 0.5 * cos(proj * u_waveFreq - u_pulsePhase);

  int colorIdx = int(mod(mod(ci + ri * 2.0, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: static branch hard-quantizes brightness into 4 levels
  // (byte-matches CPU). Modulated branch uses the smooth brightness for a
  // softer breathing pulse.
  float bright;
  if (u_modActive == 0.0) {
    float level = min(3.0, floor(waveRaw * 4.0));
    bright = 0.4 + 0.2 * level;
  } else {
    bright = 0.4 + 0.6 * waveRaw;
  }

  vec3 dotColor = bg + (paletteRGB(colorIdx) - bg) * bright;
  vec3 rgb = inside ? dotColor : bg;

  outColor = vec4(rgb, 1.0);
}
