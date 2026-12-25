// =============================================================================
//   relief-ripple-roll — concentric relief ripples rolling outward (animated)
//   3D & Dimensional family, batch basic-174
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms (lib/uniforms.glsl): u_resolution, u_seed, u_palette[24],
//   v_uv, outColor, u_modActive. u_timeSec is available but MUST NOT be used.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_ripplePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel: same radial height field, same hard floor()
//   contour bucket, same slope relief shade.

uniform float u_ripplePhase; // host-resolved phase, neutral = 0
uniform float u_rippleFreq;  // ring frequency * granularity
uniform float u_bands;       // contour band count
uniform float u_relief;      // relief shade strength

const float RRR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);

  float wavePos = radius * u_rippleFreq - u_ripplePhase;
  float heightF = 0.5 + 0.5 * sin(wavePos * RRR_TWO_PI);

  float band = floor(heightF * u_bands);
  float bucketF = floor(band);

  float slope = cos(wavePos * RRR_TWO_PI);
  float dark = 1.0 - u_relief * 0.5 * (1.0 - slope);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb * dark, 1.0);
}
