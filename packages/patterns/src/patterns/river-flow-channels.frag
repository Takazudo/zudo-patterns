// =============================================================================
//   river-flow-channels — meandering river channels flowing downstream (animated)
//   Maps & Terrain family, batch basic-194 (epic pgen#2960)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same meander warp, same hard floor() band
//   bucketing, no mix() in the static branch.

uniform float u_channelBands;  // channelBands * granularity
uniform float u_flowPhase;     // host-resolved flow offset (neutral 0)
uniform float u_meanderAmp;    // meander amplitude
uniform float u_meanderFreq;   // meander frequency

const float RFC_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Meander warps the vertical coordinate; flowPhase scrolls it along x.
  float meander = u_meanderAmp * sin((p.x + u_flowPhase) * u_meanderFreq * RFC_TWO_PI);
  float warped = p.y + meander;

  float bandF = floor(warped * u_channelBands);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent channel bands.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(warped * u_channelBands));
  }

  outColor = vec4(rgb, 1.0);
}
