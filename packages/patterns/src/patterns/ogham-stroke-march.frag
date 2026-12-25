// =============================================================================
//   ogham-stroke-march — Ogham tally strokes marching along vertical staves
//   Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_marchPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_marchPhase already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output pixel-for-pixel. Both paths use the same stave
//     mapping and the same hard floor() bucketing — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   ogham-stroke-march.ts). Uniform list MUST match buildUniforms()'s return.

// Stave column count across the short edge = staveCount * granularity.
uniform float u_staves;
// Already-modulated lateral march offset (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at marchPhase=0.
uniform float u_marchPhase;
// Structural sliders (seedRandomize:false, not modulatable). Threaded identically
// to generate(): strokes per tally group and the stroke half-width.
uniform float u_strokeGroup;
uniform float u_strokeWidth;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Short edge → u_staves cells. Mirrors CPU normalization in generate().
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = (fragCoord.x / shortEdge) * u_staves;
  float v = (fragCoord.y / shortEdge) * u_staves;

  // Column index identifies the stave; fractional position within it.
  float colF = floor(u);
  float fracU = u - colF;
  float staveDist = abs(fracU - 0.5);

  // March slides the tally rows along the stave.
  float rowBase = v + u_marchPhase;
  float rowF = floor(rowBase);
  float tallyIdx = mod(mod(rowF, u_strokeGroup) + u_strokeGroup, u_strokeGroup);
  float fracV = rowBase - floor(rowBase);
  float strokeDist = abs(fracV - 0.5);

  float bucketF;
  if (staveDist < 0.04) {
    // On the stave line itself.
    bucketF = mod(mod(colF, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
  } else if (strokeDist < u_strokeWidth && fracU > 0.5) {
    // Perpendicular tally stroke on the right of the stave.
    bucketF = mod(mod(colF + tallyIdx + 1.0, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
  } else {
    bucketF = float(PALETTE_SIZE - 1); // ground
  }

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets.
  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(bucketF));
  }

  outColor = vec4(rgb, 1.0);
}
