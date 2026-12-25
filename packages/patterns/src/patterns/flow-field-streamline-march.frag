// =============================================================================
//   flow-field-streamline-march — streamline bands marching along a noise flow
//   field (animated). Noise, Flow & Marble batch basic-168 (epic pgen#2957, pgen#2979)
// =============================================================================
//
//   User-source half. Lib chunks prepended — DO NOT redeclare. valueNoise()
//   (hash21-lattice) from helpers2.glsl is parity-safe.
//
//   NO TIME MATH — motion comes from host-resolved u_marchPhase.
//
//   CPU/GPU PARITY: the flow angle uses valueNoise() (mirror of valueNoise2D()
//   in _gpu-parity-noise.ts) and the static branch bands the streamline
//   coordinate with the same hard floor() → byte-match at marchPhase=0.

uniform float u_freq;        // noise frequency; granularity folded JS-side
uniform float u_marchPhase;  // host-resolved march scroll (neutral 0 = static)
uniform float u_streamFreq;  // streamline band frequency along the flow
uniform float u_flowTwist;   // how strongly the noise bends the flow direction

const float FSM_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Flow angle from value noise.
  float n = valueNoise(uv * u_freq);
  float angle = n * u_flowTwist;

  // Streamline coordinate = projection of position onto the flow direction.
  vec2 dir = vec2(cos(angle), sin(angle));
  float proj = uv.x * dir.x + uv.y * dir.y;

  // Band along the flow, scrolled by marchPhase. Map [-1,1]→[0,1).
  float bandArg = proj * u_streamFreq + u_marchPhase;
  float stripe = 0.5 + 0.5 * sin(bandArg * FSM_TWO_PI);

  float bandF = floor(stripe * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(stripe * float(PALETTE_SIZE)));
  }

  outColor = vec4(rgb, 1.0);
}
