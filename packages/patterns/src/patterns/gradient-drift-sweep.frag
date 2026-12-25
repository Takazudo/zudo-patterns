// =============================================================================
//   gradient-drift-sweep — drifting tilted gradient wash (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel-space
//   coordinates after the layer's pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same projection, same band fold, same palette mix.

uniform float u_driftPhase;   // host-resolved scroll offset (neutral 0 = static)
uniform float u_tiltTurns;    // gradient axis angle in turns (0..1)
uniform float u_bandCount;    // palette bands packed across one drift period
uniform float u_granularity;  // B-type zoom — folds into the projection scale

const float GDS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float ang = u_tiltTurns * GDS_TWO_PI;
  vec2 axis = vec2(cos(ang), sin(ang));

  // Project onto tilted axis, fold granularity into the projection scale.
  float proj = dot(p, axis) * u_granularity;
  float t = proj * u_bandCount + u_driftPhase;
  float f = fract(t);

  float stop = f * float(PALETTE_SIZE);
  int i0 = int(floor(stop)) % PALETTE_SIZE;
  int i1 = (i0 + 1) % PALETTE_SIZE;
  float frac = fract(stop);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — same gradient mix the CPU generate() computes.
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  } else {
    // Animated branch — identical mix (motion is carried by u_driftPhase).
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  }

  outColor = vec4(rgb, 1.0);
}
