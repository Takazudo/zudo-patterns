// =============================================================================
//   spiral-arms — rotating logarithmic spiral arms (galaxy-like)
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2541
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2)
//   — DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   the `helpers2` chunk provides toPolar() / fromPolar() / rot2().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_anglePhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_anglePhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   VISUAL:
//     N logarithmic spiral arms radiating from the center. In polar coords
//     (r, theta), the banding value is  theta + k*log(r) + anglePhase, scaled
//     by the arm count. Adding u_anglePhase to the angle rotates the entire
//     spiral about the center for a seamless spin.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must
//     match the CPU generate() output. Both paths use the same hard floor()
//     bucketing — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   spiral-arms.ts). Listed in the same order as buildUniforms() returns them.

// Number of spiral arms (folded with granularity JS-side).
uniform float u_armCount;

// Logarithmic twist coefficient k in  theta + k*log(r).
uniform float u_twist;

// Already-modulated spiral rotation phase in radians (resolveModulatedParams
// ran host-side). Neutral = 0 → static output matching CPU generate() at
// anglePhase=0. The shader contains NO time math.
uniform float u_anglePhase;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  // Center the coordinate and normalize by the smaller half-dimension so the
  // spiral is aspect-stable and visible at any canvas size (pgen#1467 guard).
  vec2 centered = fragCoord - u_resolution * 0.5;
  float scale = 0.5 * min(u_resolution.x, u_resolution.y);
  vec2 p = centered / scale;

  // Cartesian -> (radius, angle). angle in (-PI, PI].
  vec2 polar = toPolar(p);
  float r = polar.x;
  float theta = polar.y;

  // Guard the singular center: log(0) -> -inf. Floor r to a tiny epsilon.
  float rr = max(r, 1.0e-4);

  // Logarithmic-spiral banding value. Adding u_anglePhase to the angle
  // rotates the whole spiral about the center (seamless spin). Scaling by
  // u_armCount / (2*PI) maps one full turn to u_armCount color bands.
  float TWO_PI = 6.28318530717958647692;
  float band = (theta + u_anglePhase + u_twist * log(rr))
               * (u_armCount / TWO_PI);

  float bucketF = floor(band);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets for a
  // smoother spin.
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

  outColor = vec4(rgb, 1.0);
}
