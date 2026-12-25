// =============================================================================
//   growing-spot-bloom — spots blooming from a point on staggered cycles (animated)
//   Dots & Spots family, batch basic-143 (epic pgen#2934)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform. hash21()
//   comes from lib/hash.glsl (byte-exact CPU mirror in _gpu-parity-hash.ts).
//
//   NO TIME MATH — motion comes from host-resolved u_growthPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same grid origin, same floor() cell indices, same hash21 growth
//   offset, same fract growth, same hard 4-level quantize, same circle test.

uniform float u_cell;         // cell size px (BASE_CELL / granularity)
uniform float u_spotMax;      // max spot radius / half-cell
uniform float u_growthPhase;  // host-resolved growth phase (cycles)
uniform vec2  u_gridOrigin;   // canvas-center grid anchor (granularity root)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 lp = fragCoord - u_gridOrigin;

  float ci = floor(lp.x / u_cell);
  float ri = floor(lp.y / u_cell);

  float halfCell = u_cell * 0.5;
  float maxR = halfCell * u_spotMax;

  float cx = ci * u_cell + halfCell;
  float cy = ri * u_cell + halfCell;

  // Per-cell growth offset → staggered blooming. fract→[0,1).
  float offset = hash21(vec2(ci, ri));
  float grow = fract(u_growthPhase + offset);

  vec2 d = lp - vec2(cx, cy);

  int colorIdx = int(mod(mod(ci * 2.0 + ri * 5.0, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: static branch hard-quantizes the growth into 4 levels
  // (byte-matches CPU). Modulated branch uses the smooth growth for continuous
  // blooming.
  float spotR;
  if (u_modActive == 0.0) {
    float level = min(3.0, floor(grow * 4.0));
    spotR = maxR * (0.25 + 0.25 * level);
  } else {
    spotR = maxR * (0.25 + 0.75 * grow);
  }

  bool inside = dot(d, d) <= spotR * spotR;
  vec3 rgb = inside ? paletteRGB(colorIdx) : bg;

  outColor = vec4(rgb, 1.0);
}
