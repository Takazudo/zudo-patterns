// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   textile-ripple-billow-wave — weave billowing under a sine ripple (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords. NO TIME MATH — motion comes
//   from host-resolved u_ripplePhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_cells;
uniform float u_ripplePhase;
uniform float u_rippleAmp;
uniform float u_rippleFreq;

const float TBW_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;
  float v = fragCoord.y / shortEdge;

  float wave = sin((u * u_rippleFreq + u_ripplePhase) * TBW_TWO_PI);
  float vv = v + wave * u_rippleAmp;

  float cx = floor(u * u_cells);
  float cy = floor(vv * u_cells);
  float over = mod(cx + cy, 2.0);
  float baseBucket = over < 0.5 ? 1.0 : 2.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard crest test, must match CPU generate() exactly.
    float crest = wave > 0.6 ? 1.0 : 0.0;
    float bucketF = crest > 0.5 ? 4.0 : baseBucket;
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft crest sheen following the ripple.
    float crest = smoothstep(0.3, 0.9, wave);
    int base = int(mod(baseBucket, float(PALETTE_SIZE)));
    base = clamp(base, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(base), paletteRGB(4), crest);
  }

  outColor = vec4(rgb, 1.0);
}