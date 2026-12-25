// =============================================================================
//   hillshade-light-sweep — sun-angle hillshade sweeping a relief map (animated)
//   Maps & Terrain family, batch basic-194 (epic pgen#2960)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, palette, helpers2) are prepended — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_lightAzimuth.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same heightmap gradient, same Lambert shade,
//   same hard floor() band bucketing, no mix() in the static branch.

uniform float u_hillFreq;      // hillFreq * granularity
uniform float u_lightAzimuth;  // host-resolved azimuth offset, turns (neutral 0)
uniform float u_reliefBands;   // number of shaded relief bands
uniform float u_slopeGain;     // slope exaggeration

const float HLS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Light direction from the azimuth phase (in turns → radians).
  float lx = cos(u_lightAzimuth * HLS_TWO_PI);
  float ly = sin(u_lightAzimuth * HLS_TWO_PI);

  // Surface gradient of elevation = sin(x·f)·sin(y·f): analytic partials.
  float gx = u_slopeGain * cos(p.x * u_hillFreq * HLS_TWO_PI) * sin(p.y * u_hillFreq * HLS_TWO_PI);
  float gy = u_slopeGain * sin(p.x * u_hillFreq * HLS_TWO_PI) * cos(p.y * u_hillFreq * HLS_TWO_PI);

  // Lambert shade = light·(-gradient), remapped to [0,1].
  float shade = (lx * -gx + ly * -gy) * 0.5 + 0.5;

  float bandF = floor(shade * u_reliefBands);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent relief bands.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(shade * u_reliefBands));
  }

  outColor = vec4(rgb, 1.0);
}
