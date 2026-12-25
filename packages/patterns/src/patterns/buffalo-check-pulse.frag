// =============================================================================
//   buffalo-check-pulse — coarse buffalo check pulsing through the palette (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_pulsePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (overlap → base bucket {0,4,1}, shifted by
//   floor(u_pulsePhase) and wrapped through PALETTE_SIZE via hard floor()).

// Block size in pixels = blockSize / granularity (folded host-side).
uniform float u_blockScale;
// Host-resolved palette-index shift. Neutral = 0 → static output. NO time math.
uniform float u_pulsePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  float warp = floor(fragCoord.x / u_blockScale);
  float weft = floor(fragCoord.y / u_blockScale);
  float warpOn = mod(warp, 2.0);
  float weftOn = mod(weft, 2.0);
  float overlap = warpOn + weftOn; // 0 / 1 / 2

  // Base bucket for light / mid / dark.
  float baseF = overlap >= 1.5 ? 1.0 : (overlap >= 0.5 ? 4.0 : 0.0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard floor() shift, must match CPU generate() exactly.
    float shift = floor(u_pulsePhase);
    int bucket = int(mod(baseF + shift, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth crossfade between adjacent shifted buckets for a
    // continuous color pulse.
    int i0 = int(mod(baseF + floor(u_pulsePhase), float(PALETTE_SIZE)));
    int i1 = int(mod(baseF + floor(u_pulsePhase) + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_pulsePhase));
  }

  outColor = vec4(rgb, 1.0);
}
