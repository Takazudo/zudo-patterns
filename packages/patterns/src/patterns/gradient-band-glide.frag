// =============================================================================
//   gradient-band-glide — gliding diagonal gradient bands (animated)
//   Stripes & Lines family, animated batch basic-142 (pgen#2938)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_glidePhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same projected
//   band coordinate, same floor() bucketing, same intra-band gradient mix().
//
//   Uniform list MUST match buildUniforms() in gradient-band-glide.ts 1:1.

uniform float u_bandCount;   // gradient band count = bandCount * granularity
uniform float u_angle;       // band axis angle in turns
uniform float u_glidePhase;  // host-resolved band scroll, neutral = 0

const float GBG_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;
  // v: 0 at top, 1 at bottom (flip GL bottom-left origin to match CPU).
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  float theta = u_angle * GBG_TWO_PI;
  vec2 axis = vec2(cos(theta), sin(theta));
  float t = (u * axis.x + v * axis.y) * 0.5 + 0.5;

  float band = t * u_bandCount + u_glidePhase;
  float bucketF = floor(band);
  float frac = band - bucketF;

  int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
  int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
  i0 = clamp(i0, 0, PALETTE_SIZE - 1);
  i1 = clamp(i1, 0, PALETTE_SIZE - 1);

  // Both branches share the same intra-band gradient (already smooth).
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — mirrors CPU generate() exactly.
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  } else {
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  }

  outColor = vec4(rgb, 1.0);
}
