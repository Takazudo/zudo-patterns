// =============================================================================
//   retro-sunray-spin — Retro spinning sunburst of alternating rays (animated)
//   Art Movements & Retro family, batch basic-190 (epic pgen#2960)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_spinPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same polar mapping, same spin offset, same floor() ray index,
//   same parity test, same rim darkening, same per-ray color index.

uniform float u_rays;       // ray count (rays * granularity)
uniform float u_rimDarken;  // rim darkening rate
uniform float u_spinPhase;  // host-resolved spin rotation (radians)

const float SR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);
  float angle = atan(p.y, p.x);
  float ang01 = (angle - u_spinPhase) / SR_TWO_PI + 0.5;

  float rayRaw = floor(ang01 * u_rays);
  float rayParity = mod(mod(rayRaw, 2.0) + 2.0, 2.0);

  float dark = 1.0 / (1.0 + radius * u_rimDarken);

  vec3 bg = paletteRGB(0);
  int colorIdx = int(mod(mod(rayRaw, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  // §u_modActive gate: hard parity ray test on both branches (crisp sunburst);
  // static branch byte-matches CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = (rayParity < 0.5) ? paletteRGB(colorIdx) * dark : bg * dark;
  } else {
    rgb = (rayParity < 0.5) ? paletteRGB(colorIdx) * dark : bg * dark;
  }

  outColor = vec4(rgb, 1.0);
}
