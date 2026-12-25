// =============================================================================
//   memphis-bounce-blocks — Memphis blocks bouncing in a wave (animated)
//   Art Movements & Retro family, batch basic-190 (epic pgen#2960)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_bouncePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same grid origin, same floor() cell indices, same per-column
//   cosine bounce, same hard block test.

uniform float u_cell;         // cell size px (BASE_CELL / granularity)
uniform float u_bounceAmp;    // bounce amplitude / cell
uniform float u_blockScale;   // block half-size / half-cell
uniform float u_bouncePhase;  // host-resolved bounce phase (radians)
uniform vec2  u_gridOrigin;   // canvas-center grid anchor (granularity root)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 lp = fragCoord - u_gridOrigin;

  float ci = floor(lp.x / u_cell);
  float ri = floor(lp.y / u_cell);

  float halfCell = u_cell * 0.5;
  float blockHalf = halfCell * u_blockScale;
  float amp = u_cell * u_bounceAmp;

  float bounce = amp * cos(ci * 1.3 - u_bouncePhase);

  vec2 f;
  f.x = lp.x - (ci * u_cell + halfCell);
  f.y = lp.y - (ri * u_cell + halfCell) - bounce;

  bool inside = abs(f.x) <= blockHalf && abs(f.y) <= blockHalf;

  int colorIdx = int(mod(mod(ci * 3.0 + ri * 5.0, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: hard block test on both branches (crisp Memphis blocks);
  // static branch byte-matches CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  } else {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  }

  outColor = vec4(rgb, 1.0);
}
