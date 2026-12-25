// =============================================================================
//   triangle-wave-sweep — sweeping triangle-wave bands (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel coords. NO TIME MATH — motion from host-resolved u_sweepPhase.
//   u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same triangle wave, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in triangle-wave-sweep.ts.

uniform float u_bandScale;   // bandCount / granularity — vertical bands across short edge
uniform float u_sweepPhase;  // host-resolved horizontal band scroll; neutral = 0
uniform float u_waveAmp;     // row-driven displacement amplitude (band units)
uniform float u_waveFreq;    // vertical triangle-wave frequency

// Triangle wave on [0,1) period → ranges [0,1]. Mirrors triWave() in the .ts.
float triWave(float t) {
  float f = t - floor(t);
  return abs(f * 2.0 - 1.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float uy = (fragCoord.y / shortEdge) * u_waveFreq;
  float disp = (triWave(uy) * 2.0 - 1.0) * u_waveAmp;
  float ux = (fragCoord.x / shortEdge) * u_bandScale;

  float band = ux + disp + u_sweepPhase;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
