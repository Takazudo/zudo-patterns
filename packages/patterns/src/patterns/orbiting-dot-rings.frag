// =============================================================================
//   orbiting-dot-rings — dots orbiting their cell centers (animated)
//   Dots & Spots family, batch basic-143 (epic pgen#2934)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform. hash21()
//   comes from lib/hash.glsl (byte-exact CPU mirror in _gpu-parity-hash.ts).
//
//   NO TIME MATH — motion comes from host-resolved u_orbitPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same grid origin, same floor() cell indices, same hash21 start
//   angle, same orbit offset, same circle test, same color index.

uniform float u_cell;         // cell size px (BASE_CELL / granularity)
uniform float u_dotSize;      // dot radius / half-cell
uniform float u_orbitRadius;  // orbit radius / half-cell
uniform float u_orbitPhase;   // host-resolved orbit phase (radians)
uniform vec2  u_gridOrigin;   // canvas-center grid anchor (granularity root)

const float ODR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 lp = fragCoord - u_gridOrigin;

  float ci = floor(lp.x / u_cell);
  float ri = floor(lp.y / u_cell);

  float halfCell = u_cell * 0.5;
  float dotR = halfCell * u_dotSize;
  float orbR = halfCell * u_orbitRadius;

  float cellCx = ci * u_cell + halfCell;
  float cellCy = ri * u_cell + halfCell;

  // Per-cell start angle → staggered orbits.
  float startAngle = hash21(vec2(ci, ri)) * ODR_TWO_PI;
  float angle = u_orbitPhase + startAngle;
  float dotCx = cellCx + cos(angle) * orbR;
  float dotCy = cellCy + sin(angle) * orbR;

  vec2 d = lp - vec2(dotCx, dotCy);
  bool inside = dot(d, d) <= dotR * dotR;

  int colorIdx = int(mod(mod(ci * 3.0 + ri * 2.0, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: orbiting is a pure position movement with no per-pixel
  // interpolation — the static and modulated branches are identical (byte-matches
  // CPU either way).
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  } else {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  }

  outColor = vec4(rgb, 1.0);
}
