// =============================================================================
//   twilight-band-shift — drifting horizontal temperature bands (animated)
//   Foundations family, animated batch basic-141 (pgen#2936)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shiftPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same band
//   coordinate, same floor() bucketing, same soft-edge blend fraction.
//
//   Uniform list MUST match buildUniforms() in twilight-band-shift.ts 1:1.

uniform float u_bandCount;   // horizontal band count = bandCount * granularity
uniform float u_softness;    // 0..0.5 soft-edge fraction between bands
uniform float u_shiftPhase;  // host-resolved vertical scroll (in bands), neutral 0

void main() {
  vec2 fragCoord = patternFragCoord();
  // v: 0 at top, 1 at bottom (flip GL bottom-left origin to match CPU).
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  float band = v * u_bandCount + u_shiftPhase;
  float bucketF = floor(band);
  float within = band - bucketF;

  int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
  int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
  i0 = clamp(i0, 0, PALETTE_SIZE - 1);
  i1 = clamp(i1, 0, PALETTE_SIZE - 1);

  // Soft transition: blend the bottom `softness` fraction of each band.
  float blend = 0.0;
  if (u_softness > 0.0 && within > 1.0 - u_softness) {
    blend = (within - (1.0 - u_softness)) / u_softness;
  }

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — mirrors CPU generate() exactly.
    rgb = mix(paletteRGB(i0), paletteRGB(i1), blend);
  } else {
    // Animated branch — same blend (already smooth across the band stack).
    rgb = mix(paletteRGB(i0), paletteRGB(i1), blend);
  }

  outColor = vec4(rgb, 1.0);
}
