// =============================================================================
//   blink-dot-array — dots winking on and off in a twinkle (animated)
//   Dots & Spots family, batch basic-143 (epic pgen#2934)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform. hash21()
//   comes from lib/hash.glsl (byte-exact CPU mirror in _gpu-parity-hash.ts).
//
//   NO TIME MATH — motion comes from host-resolved u_blinkPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same grid origin, same floor() cell indices, same hash21 phase
//   offset, same cos threshold, same circle test, same color index.

uniform float u_cell;        // cell size px (BASE_CELL / granularity)
uniform float u_dotSize;     // dot radius / half-cell
uniform float u_onFraction;  // fraction of dots lit (drives threshold)
uniform float u_blinkPhase;  // host-resolved blink phase (radians)
uniform vec2  u_gridOrigin;  // canvas-center grid anchor (granularity root)

const float BDA_TWO_PI = 6.28318530717958647692;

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
  bool inCircle = dot(d, d) <= dotR * dotR;

  // Per-cell phase offset → staggered blinking.
  float offset = hash21(vec2(ci, ri)) * BDA_TWO_PI;
  float thresh = 1.0 - 2.0 * u_onFraction;
  bool lit = cos(u_blinkPhase + offset) >= thresh;

  int colorIdx = int(mod(mod(ci * 5.0 + ri * 3.0, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: blinking is a hard on/off boolean — the static and
  // modulated branches are identical (byte-matches CPU either way).
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = (inCircle && lit) ? paletteRGB(colorIdx) : bg;
  } else {
    rgb = (inCircle && lit) ? paletteRGB(colorIdx) : bg;
  }

  outColor = vec4(rgb, 1.0);
}
