// =============================================================================
//   adinkra-ring-pulse — concentric Adinkra rings, pulsing outward (animated)
//   Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_ringPulse.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel: same polar mapping, same hard floor() ring/spoke bucket
//     (no mix() in the static branch) and the same spoke shade.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   adinkra-ring-pulse.ts). Uniform list MUST match buildUniforms()'s return.

// Concentric ring density (ringDensity * granularity, folded JS-side).
uniform float u_ringDensity;

// Already-modulated radial ring offset (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_ringPulse;

// Number of angular spokes radiating from the medallion center.
uniform float u_spokes;

// Spoke contrast — darkening of the spoke gaps.
uniform float u_spokeContrast;

const float AR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = length(p);
  float angle = atan(p.y, p.x);
  float ang01 = angle / AR_TWO_PI + 0.5;

  float ring = floor(rm * u_ringDensity + u_ringPulse);
  float spoke = floor(ang01 * u_spokes);
  float bandRaw = ring + spoke;

  float spokeParity = mod(mod(spoke, 2.0) + 2.0, 2.0);
  float shade = spokeParity == 0.0 ? 1.0 : (1.0 - u_spokeContrast);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets.
  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(mod(bandRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(mod(bandRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    int i1 = int(mod(mod(bandRaw + 1.0, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(rm * u_ringDensity + u_ringPulse));
  }

  outColor = vec4(min(rgb * shade, vec3(1.0)), 1.0);
}
