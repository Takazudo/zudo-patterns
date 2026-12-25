// =============================================================================
//   crescent-ripple-rings — offset crescent ripple rings expanding (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_rippleOffset. The host runs
//   resolveModulatedParams BEFORE buildUniforms, so it already holds the
//   per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same crescent metric, same hard floor() bucket).

uniform float u_rippleK;       // rippleDensity * granularity
uniform float u_rippleOffset;  // host-resolved outward expand (neutral 0)
uniform float u_crescentShift; // second-field offset carving the hilal
uniform float u_crescentSharp; // crescent metric power

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Primary radial field about the center.
  float r1 = length(p);
  // Second field offset along +x carves the crescent profile.
  vec2 o = vec2(p.x - u_crescentShift, p.y);
  float r2 = length(o);

  // Crescent metric: difference of the two fields, sharpened.
  float diff = r1 - r2;
  float cres = sign(diff) * pow(abs(diff), u_crescentSharp);

  float band = (r1 + cres) * u_rippleK - u_rippleOffset;
  float bucketF = floor(band);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
