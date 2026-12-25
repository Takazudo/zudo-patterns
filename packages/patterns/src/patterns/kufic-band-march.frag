// =============================================================================
//   kufic-band-march — angular Kufic-script grid bands marching (animated)
//   Cultural Patterns +20 Wave 5, batch basic-180, sub pgen#2993 (islamic-arabesque)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//     u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but
//     MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_marchOffset. The host runs
//   resolveModulatedParams BEFORE buildUniforms, so it already holds the
//   per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same grid quantization, same hard floor()).

uniform float u_cellK;        // cellDensity * granularity
uniform float u_marchOffset;  // host-resolved diagonal march (neutral 0)
uniform float u_scriptSteps;  // quantized script steps per band cycle
uniform float u_skew;         // diagonal stroke skew

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Grid cell coordinates.
  float gx = floor(uv.x * u_cellK);
  float gy = floor(uv.y * u_cellK);

  // Diagonal march coordinate, quantized into blocky script steps.
  float diag = gx + gy * u_skew + u_marchOffset * u_cellK;
  float stepped = floor(diag / u_scriptSteps);

  // Per-cell parity so cells read as woven strokes, not pure stripes.
  float parity = mod(mod(gx + gy, 2.0) + 2.0, 2.0);
  float band = stepped + parity;
  float bucketF = floor(band);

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
