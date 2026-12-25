// =============================================================================
//   vortex-swirl — spiraling whirlpool of colored streaks
//   GLSL Animated Patterns epic pgen#2522
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `helpers2` chunk provides toPolar()/fromPolar() (used below).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_rotPhase uniform. The host
//     (use-gpu-canvas) runs resolveModulatedParams BEFORE calling buildUniforms,
//     so u_rotPhase already holds the per-frame rotation. Never read u_timeSec.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output pixel-for-pixel. Both paths band the swirl angle into the palette
//     with the same hard floor() bucketing — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   vortex-swirl.ts). Uniform list MUST match buildUniforms()'s return order.

// Number of spiral arms / angular streaks around the vortex.
uniform float u_arms;

// Twist strength for the radius-dependent angular shear (angle += twist / r).
uniform float u_twist;

// Radial streak frequency after granularity fold (= 6 * granularity).
uniform float u_radialFreq;

// Already-modulated rotation phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at rotPhase=0.
// The shader contains NO time math.
uniform float u_rotPhase;

const float VORTEX_TWO_PI = 6.28318530717958647692;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform (translate/rotate/
  // skew/crop). Use this rather than v_uv * u_resolution.
  vec2 fragCoord = patternFragCoord();

  // Center + normalize against the shorter half-dimension so the vortex stays
  // circular and fills both landscape and square canvases. Mirrors CPU:
  //   px = (x - cx) / minHalf, py = (y - cy) / minHalf
  vec2 center = u_resolution * 0.5;
  float minHalf = min(u_resolution.x, u_resolution.y) * 0.5;
  vec2 p = (fragCoord - center) / minHalf;

  // Cartesian → polar via helpers2 toPolar(): (radius, angle).
  vec2 polar = toPolar(p);
  float r = polar.x;
  float angle = polar.y;

  // Radius-dependent angular twist: angle += twist / r winds straight bands
  // into a spiral. Guard r→0 at the center to keep the term finite. Mirrors
  // the CPU `swirl` expression exactly.
  float rSafe = max(r, 1e-3);
  float swirl = angle + u_twist / rSafe + r * u_radialFreq + u_rotPhase;

  // Band the swirl angle into u_arms streaks cycling through the palette.
  float f = (swirl / VORTEX_TWO_PI) * u_arms;
  float bucketF = floor(f);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output interpolates between adjacent palette buckets for a
  // smoother painterly swirl during the spin.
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
