// =============================================================================
//   strand-runner-halo — a traveling glow halo running along interlaced strands
//   (animated). Batch basic-158, epic pgen#2956 (Knots, Braids & Interlace).
// =============================================================================
//   NO TIME MATH — motion from host-resolved u_strandRunnerPhase.
//   u_timeSec is available but MUST NOT be used for motion.
//   CPU/GPU parity: u_modActive==0.0 branch matches CPU generate().

uniform float u_strandRunnerPhase; // glow travel offset along the strands
uniform float u_cellScale;         // base strand period * granularity
uniform float u_strandCount;       // number of parallel strands
uniform float u_haloGain;          // glow halo brightness gain

const float SRH_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = fragCoord / u_cellScale;

  // Strand lanes run vertically; the over/under weave shifts each lane in Y.
  float lane = floor(uv.x * u_strandCount);
  float weave = uv.y + 0.25 * sin(lane * 1.7);
  float band = lane + weave;

  float bucketF = floor(band);

  // Traveling halo: a bright pulse running along Y, offset per lane.
  float runner = fract(weave - u_strandRunnerPhase + lane * 0.13);
  float halo = smoothstep(0.0, 0.15, runner) * (1.0 - smoothstep(0.15, 0.4, runner));
  float shade = mix(1.0 - u_haloGain * 0.3, 1.0 + u_haloGain * 0.4, halo);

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

  outColor = vec4(clamp(rgb * shade, 0.0, 1.0), 1.0);
}
