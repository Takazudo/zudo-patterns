// =============================================================================
//   iso-cube-wave-roll — isometric cube columns rolling on a diagonal wave
//   3D & Dimensional family, batch basic-174 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_rollPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output pixel-for-pixel: same iso lattice indices, same hard floor()
//     bucketing, same vertical shade.

uniform float u_divisions;   // gridDensity * granularity
uniform float u_rollPhase;   // host-resolved phase, neutral = 0
uniform float u_waveFreq;    // diagonal wave spatial frequency
uniform float u_faceShade;   // vertical shade contrast

void main() {
  vec2 fragCoord = patternFragCoord();

  float maxDim = max(u_resolution.x, u_resolution.y);
  float cell = maxDim / max(2.0, u_divisions);

  float cx = (fragCoord.x - u_resolution.x * 0.5) / cell;
  float cy = (fragCoord.y - u_resolution.y * 0.5) / cell;

  // Isometric lattice indices (2:1 inverse projection).
  float ic = floor(cx + cy * 2.0);
  float ir = floor(cy * 2.0 - cx);

  // Travelling diagonal height wave.
  float wave = 0.5 + 0.5 * sin((ic + ir) * u_waveFreq + u_rollPhase);

  float band = ic + ir + floor(wave * 4.0);
  float bucketF = floor(band);

  float frac = cy - floor(cy);
  float dark = 1.0 - u_faceShade * frac;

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
