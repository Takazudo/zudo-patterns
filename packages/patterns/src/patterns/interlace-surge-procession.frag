// =============================================================================
//   interlace-surge-procession — interlaced bands marching in a wave-like
//   procession (animated). Batch basic-158, epic pgen#2956.
// =============================================================================
//   NO TIME MATH — motion from host-resolved u_interlaceSurgePhase.
//   u_timeSec is available but MUST NOT be used for motion.
//   CPU/GPU parity: u_modActive==0.0 branch matches CPU generate().

uniform float u_interlaceSurgePhase; // procession march offset
uniform float u_cellScale;           // base interlace cell period * granularity
uniform float u_interlaceRows;       // number of interlaced rows
uniform float u_waveAmp;             // crossing wave amplitude

const float ISP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = fragCoord / u_cellScale;

  float row = floor(uv.y * u_interlaceRows);
  // The crossing wave marches across X with the surge phase; alternate rows
  // are offset half a phase so they interlace over/under.
  float surge = uv.x - u_interlaceSurgePhase;
  float wave = u_waveAmp * sin((surge + row * 0.5) * ISP_TWO_PI);
  float band = row + uv.x + wave;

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
