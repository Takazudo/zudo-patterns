// =============================================================================
//   scatter-drift-field — scattered dots drifting sideways (animated)
//   Dots & Spots family, batch basic-143 (epic pgen#2934)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform. hash22()
//   comes from lib/hash.glsl (byte-exact CPU mirror in _gpu-parity-hash.ts).
//
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same drift shift, same floor() cell indices, same hash22 jitter,
//   same circle test, same per-cell color index.

uniform float u_cell;        // cell size px (BASE_CELL / granularity)
uniform float u_dotRadius;   // dot radius px (granularity-scaled)
uniform float u_driftPhase;  // host-resolved horizontal drift (px)

void main() {
  vec2 fragCoord = patternFragCoord();

  // Drift shifts the sample x; field scrolls.
  vec2 s = vec2(fragCoord.x + u_driftPhase, fragCoord.y);

  float ci = floor(s.x / u_cell);
  float ri = floor(s.y / u_cell);

  // Jitter the dot center within the cell by a per-cell hash.
  vec2 j = hash22(vec2(ci, ri));
  float cx = (ci + j.x) * u_cell;
  float cy = (ri + j.y) * u_cell;

  vec2 d = s - vec2(cx, cy);
  bool inside = dot(d, d) <= u_dotRadius * u_dotRadius;

  int colorIdx = int(mod(mod(ci - ri, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: both branches use the same circle test — this pattern's
  // motion is a pure coordinate drift with no per-pixel interpolation, so the
  // static and modulated branches are identical (byte-matches CPU either way).
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  } else {
    rgb = inside ? paletteRGB(colorIdx) : bg;
  }

  outColor = vec4(rgb, 1.0);
}
