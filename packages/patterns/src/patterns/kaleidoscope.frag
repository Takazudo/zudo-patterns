// =============================================================================
//   kaleidoscope — mirrored radial N-fold symmetry over an fbm/voronoi field
//   GLSL Animated Patterns epic pgen#2522, Wave 5 / sub pgen#2543
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette) plus the
//   helpers2 chunk (rot2, toPolar/fromPolar, voronoiF1F2, hash22, …) — DO NOT
//   redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     u_timeSec is available but MUST NOT be used for motion. Motion comes
//     entirely from the host-resolved u_rotPhase uniform. The host
//     (use-gpu-canvas) runs resolveModulatedParams BEFORE calling buildUniforms,
//     so u_rotPhase already holds the per-frame value. Never reference u_timeSec.
//
//   VISUAL:
//     Fold the plane into N angular mirror sectors. The polar angle is wrapped
//     into one wedge of width 2π/N and reflected within that wedge, producing
//     N-fold mirror symmetry. The source field (fbm warped by a voronoi cell
//     hash) is sampled THROUGH the fold and rotated by u_rotPhase beneath the
//     symmetry, so the kaleidoscope appears to slowly turn while its mirror
//     structure stays fixed.
//
//   CPU/GPU PARITY:
//     The field is seed-INDEPENDENT (u_seed is not fed into the field domain)
//     so the CPU generate() and this shader compute the SAME folded field and
//     use the SAME hard floor()-bucket scheme. Pixel-exact equality is not
//     guaranteed for fbm/voronoi (the GPU simplex/hash twins use a different
//     gradient table than packages/core — see lib/noise2d.glsl), but the fold,
//     the warp argument structure, and the bucketing all match. When
//     u_modActive == 0.0 the palette index is the hard floor()-bucket; when 1.0
//     it may mix() between adjacent palette buckets for smoother animation.
//
//   Pattern-specific uniforms — order matches buildUniforms() in kaleidoscope.ts.

// Number of angular mirror sectors (N-fold symmetry). Already folded with
// granularity-independent; integer-valued float (e.g. 6.0).
uniform float u_sectors;

// Field frequency after granularity fold (= baseScale * granularity). Higher
// granularity → finer kaleidoscopic detail.
uniform float u_fieldScale;

// Already-modulated rotation phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at rotPhase=0.
// Rotates the source field beneath the symmetry fold. NO time math.
uniform float u_rotPhase;

const float KAL_TWO_PI = 6.28318530717958647692;

// Sample the kaleidoscope scalar field at a folded polar coordinate.
// Seed-independent so CPU and GPU agree bit-for-bit on the bucketing input.
float kaleidoField(vec2 centered, float aspect) {
  // Aspect-correct so sectors stay angularly even on non-square canvases.
  vec2 p = vec2(centered.x * aspect, centered.y);

  // Cartesian → polar. helpers2 toPolar returns (radius, angle), angle in (-π, π].
  vec2 rt = toPolar(p);
  float radius = rt.x;
  float angle = rt.y;

  // Fold the angle into one mirror wedge of width 2π/N, then reflect within it.
  float wedge = KAL_TWO_PI / u_sectors;
  float a = mod(angle, wedge);          // [0, wedge)
  a = abs(a - 0.5 * wedge);             // reflect → [0, wedge/2], mirror symmetry

  // Rotate the SOURCE field beneath the fold by the host-resolved phase.
  float sampleAngle = a + u_rotPhase;

  // Reconstruct a folded cartesian sample point scaled into field space.
  vec2 folded = fromPolar(vec2(radius, sampleAngle)) * u_fieldScale;

  // Voronoi cell structure → crisp facets; fbm warp → organic richness.
  // The warp argument structure mirrors the CPU generate(): the radial term is
  // added to X, and an explicit 4-octave count is passed (the lib fbm() has no
  // single-argument overload — octaves must be supplied).
  vec3 vor = voronoiF1F2(folded);
  float warp = fbm(vec2(folded.x * 0.5 + radius * u_fieldScale, folded.y * 0.5), 4.0);
  // F2 - F1 gives clean cell edges; combine with warp + radial banding.
  float edges = vor.y - vor.x;
  float field = edges * 0.6 + warp * 0.5 + radius * u_fieldScale * 0.15;
  return field;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  // Center coords to [-0.5, 0.5] around the canvas midpoint.
  vec2 centered = fragCoord / u_resolution - 0.5;
  float aspect = u_resolution.x / u_resolution.y;

  float field = kaleidoField(centered, aspect);

  // Map the continuous field to a palette index. fract() keeps it cyclic so the
  // full palette is exercised; floor() is the hard bucket (byte-stable vs CPU).
  float f = field * float(PALETTE_SIZE);
  float bucketF = floor(f);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket via floor + mod, must match CPU generate().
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
