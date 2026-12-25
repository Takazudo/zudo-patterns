// =============================================================================
//   breaker-crest-scroll — breaking-wave crests scrolling (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. PALETTE_SIZE/
//   paletteRGB from palette.glsl; patternFragCoord() from transform.glsl.
//
//   NO TIME MATH — motion from host-resolved u_crestPhase. At u_modActive==0.0
//   the GPU hard-thresholds foam + floor()-buckets the crest face so it
//   byte-matches CPU generate(); the modulated branch softens the foam edge.

uniform float u_row;         // crest row pitch px (= BASE_ROW / granularity)
uniform float u_crestPhase;  // host-resolved horizontal scroll px; neutral 0
uniform float u_crestAmp;    // crest amplitude px
uniform float u_crestLength; // crest wavelength px
uniform float u_faceBands;   // depth-shade bands down each crest face

const float BC_TWO_PI = 6.28318530717958647692;
const float BC_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  float ri = floor(fragCoord.y / u_row);
  float baseY = ri * u_row;
  float parity = mod(ri, 2.0);
  float stagger = parity * BC_PI;
  float crestY = baseY + u_row * 0.5
    + u_crestAmp * sin(BC_TWO_PI * (fragCoord.x + u_crestPhase) / u_crestLength + stagger);

  float below = fragCoord.y - crestY;
  float foamWidth = max(2.0, u_row * 0.08);

  vec3 rgb;
  if (u_modActive == 0.0) {
    if (abs(below) <= foamWidth) {
      rgb = paletteRGB(PALETTE_SIZE - 1); // foam
    } else if (below > 0.0) {
      float t = min(1.0, below / u_row);
      float bandRaw = floor(t * u_faceBands);
      int faceMod = PALETTE_SIZE - 2;
      int colorIdx = 1 + int(mod(bandRaw + ri, float(faceMod)));
      colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 2);
      rgb = paletteRGB(colorIdx);
    } else {
      rgb = paletteRGB(0);
    }
  } else {
    // Animated branch — soften the foam edge for nicer motion.
    if (abs(below) <= foamWidth) {
      float f = 1.0 - abs(below) / foamWidth;
      vec3 face = paletteRGB(1);
      rgb = mix(face, paletteRGB(PALETTE_SIZE - 1), smoothstep(0.0, 1.0, f));
    } else if (below > 0.0) {
      float t = min(1.0, below / u_row);
      float bandRaw = floor(t * u_faceBands);
      int faceMod = PALETTE_SIZE - 2;
      int colorIdx = 1 + int(mod(bandRaw + ri, float(faceMod)));
      colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 2);
      rgb = paletteRGB(colorIdx);
    } else {
      rgb = paletteRGB(0);
    }
  }

  outColor = vec4(rgb, 1.0);
}
