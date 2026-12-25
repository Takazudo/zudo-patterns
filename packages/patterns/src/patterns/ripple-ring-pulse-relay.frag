// =============================================================================
//   ripple-ring-pulse-relay — concentric ripple rings relaying outward (animated)
//   Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_ripplePhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel: same radius normalization, same hard floor() bucketing,
//     same ring-weight gate.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   ripple-ring-pulse-relay.ts). Uniform list MUST match buildUniforms()'s return.

// Ring band count across the short half-edge (= ringCount * granularity).
uniform float u_ringScale;

// Already-modulated outward ripple phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at ripplePhase=0.
uniform float u_ripplePhase;

// Ring edge softness / weight as a fraction of band width.
uniform float u_ringWeight;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;

  // Ring-band coordinate relayed outward by ripplePhase.
  float band = r * u_ringScale - u_ripplePhase;
  float bucketF = floor(band);
  float frac = band - bucketF;

  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);
  vec3 ring = paletteRGB(bucket);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ring/gap edge, must match CPU generate() exactly.
    rgb = (frac < u_ringWeight) ? ring : bg;
  } else {
    // Animated branch — soft-edged ring for smoother relay.
    float edge = smoothstep(u_ringWeight, u_ringWeight - 0.15, frac);
    rgb = mix(bg, ring, edge);
  }

  outColor = vec4(rgb, 1.0);
}
