// =============================================================================
//   undertow-swell-heave — undulating ocean swell contour bands (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. PALETTE_SIZE/
//   paletteRGB from palette.glsl; patternFragCoord() from transform.glsl.
//
//   NO TIME MATH — motion from host-resolved u_heavePhase. At u_modActive==0.0
//   the GPU hard floor()-buckets the height field so it byte-matches CPU
//   generate(); the modulated branch interpolates between contour bands.

uniform float u_wavelength;   // swell wavelength px (= BASE_WAVELENGTH / granularity)
uniform float u_heavePhase;   // host-resolved swell heave phase; neutral 0
uniform float u_contourBands; // palette contour bands
uniform float u_crossAngle;   // angle (radians) between the two sine trains
uniform float u_undertowAmp;  // relative amplitude of the undertow train

const float US_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float k = US_TWO_PI / u_wavelength;
  float d2x = cos(u_crossAngle);
  float d2y = sin(u_crossAngle);

  float h1 = sin(k * fragCoord.x + u_heavePhase);
  float h2 = sin(k * (fragCoord.x * d2x + fragCoord.y * d2y) - u_heavePhase);
  float swell = h1 + u_undertowAmp * h2;
  float norm = (swell / (1.0 + u_undertowAmp)) * 0.5 + 0.5;

  float bandRaw = floor(norm * u_contourBands);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int band = int(mod(bandRaw, float(PALETTE_SIZE)));
    band = clamp(band, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(band);
  } else {
    int i0 = int(mod(bandRaw, float(PALETTE_SIZE)));
    int i1 = int(mod(bandRaw + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(norm * u_contourBands));
  }

  outColor = vec4(rgb, 1.0);
}
