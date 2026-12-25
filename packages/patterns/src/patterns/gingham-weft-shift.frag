// =============================================================================
//   gingham-weft-shift — gingham whose horizontal weft marches sideways (animated)
//   Batch 278 — checks-plaids +5 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_weftPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_weftPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same cell coords, same hard floor() bucketing:
//   overlap 2 → palette[1], overlap 1 → palette[4], overlap 0 → palette[0]).

// Check size in pixels = checkSize / granularity (folded host-side).
uniform float u_cellScale;
// Host-resolved weft band offset. Neutral = 0 → static output. NO time math.
uniform float u_weftPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Warp (vertical stripes) and weft (horizontal stripes, host-shifted).
  float warp = floor(fragCoord.x / u_cellScale);
  float weft = floor(fragCoord.y / u_cellScale + u_weftPhase);
  float warpOn = mod(warp, 2.0);
  float weftOn = mod(weft, 2.0);
  float overlap = warpOn + weftOn;

  vec3 light = paletteRGB(0);
  vec3 mid = paletteRGB(4);
  vec3 dark = paletteRGB(1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    rgb = overlap >= 1.5 ? dark : (overlap >= 0.5 ? mid : light);
  } else {
    // Animated branch — soft transition along the weft band so the marching
    // weave reads as a smooth slide instead of hard pops.
    vec3 thisCell = overlap >= 1.5 ? dark : (overlap >= 0.5 ? mid : light);
    // Neighbouring weft row's bucket (weftOn flipped).
    float nbWeftOn = 1.0 - weftOn;
    float nbOverlap = warpOn + nbWeftOn;
    vec3 nbCell = nbOverlap >= 1.5 ? dark : (nbOverlap >= 0.5 ? mid : light);
    float weftFrac = fract(fragCoord.y / u_cellScale + u_weftPhase);
    float t = smoothstep(0.85, 1.0, weftFrac);
    rgb = mix(thisCell, nbCell, t);
  }

  outColor = vec4(rgb, 1.0);
}
