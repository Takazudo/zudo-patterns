// =============================================================================
//   radial-pulse-bloom — pulsing radial glow rings (animated)
//   Foundations family, animated batch basic-141 (pgen#2936)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same radial ring
//   coordinate, same floor() bucketing, same ring intensity + falloff.
//
//   Uniform list MUST match buildUniforms() in radial-pulse-bloom.ts 1:1.

uniform float u_ringDensity;  // rings per unit radius = ringDensity * granularity
uniform float u_pulseAmount;  // pulse amplitude
uniform float u_glowFalloff;  // radial glow falloff
uniform float u_pulsePhase;   // host-resolved pulse phase, neutral = 0

const float RPB_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  float r = length(p);

  float pulse = sin(u_pulsePhase) * u_pulseAmount;
  float ringCoord = r * u_ringDensity + pulse;
  float bucketF = floor(ringCoord);

  float within = ringCoord - bucketF;
  float ring = sin(within * RPB_PI);
  float falloff = 1.0 / (1.0 + r * u_glowFalloff);
  float intensity = clamp(ring * falloff, 0.0, 1.0);

  vec3 bg = paletteRGB(0);
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ring pick, must match CPU generate().
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = mix(bg, paletteRGB(bucket), intensity);
  } else {
    // Animated branch — blend across adjacent rings for a smoother bloom.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    vec3 ringCol = mix(paletteRGB(i0), paletteRGB(i1), within);
    rgb = mix(bg, ringCol, intensity);
  }

  outColor = vec4(rgb, 1.0);
}
