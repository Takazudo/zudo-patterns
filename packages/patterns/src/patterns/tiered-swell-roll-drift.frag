// =============================================================================
//   tiered-swell-roll-drift — layered parallax swell silhouettes (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. PALETTE_SIZE/
//   paletteRGB from palette.glsl; patternFragCoord() from transform.glsl.
//
//   NO TIME MATH — motion from host-resolved u_driftPhase. At u_modActive==0.0
//   the GPU uses the same hard "first covering layer wins" occlusion as CPU
//   generate() (byte-match); the modulated branch is identical here (clean
//   silhouettes — no smoothing needed) but kept behind the gate for contract
//   uniformity.

#define TSRD_LAYERS 5

uniform float u_wavelength;  // front-layer wavelength px (= BASE_WAVELENGTH / granularity)
uniform float u_driftPhase;  // host-resolved horizontal drift px; neutral 0
uniform float u_swellAmp;    // front-layer swell amplitude px
uniform float u_layerSpread; // vertical spread of layer horizons (0..1)
uniform float u_parallax;    // front/back drift-rate ratio

const float TS_TWO_PI = 6.28318530717958647692;

int coverIndex(vec2 fragCoord) {
  int colorIdx = 0;
  for (int l = 0; l < TSRD_LAYERS; l++) {
    float fl = float(l) / float(TSRD_LAYERS - 1);
    float baseLine = u_resolution.y * (1.0 - u_layerSpread * (1.0 - fl)) - u_resolution.y * 0.05;
    float amp = u_swellAmp * (1.0 - 0.6 * fl);
    float speed = u_parallax - (u_parallax - 1.0) * fl;
    float wl = u_wavelength * (1.0 + 0.5 * fl);
    float horizon = baseLine
      + amp * sin(TS_TWO_PI * (fragCoord.x + u_driftPhase * speed) / wl + fl * 1.7);
    if (fragCoord.y >= horizon) {
      colorIdx = 1 + (l - (l / (PALETTE_SIZE - 1)) * (PALETTE_SIZE - 1));
      break;
    }
  }
  return colorIdx;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  int colorIdx = coverIndex(fragCoord);
  colorIdx = clamp(colorIdx, 0, PALETTE_SIZE - 1);

  // u_modActive gate kept for contract uniformity; silhouettes are identical on
  // both branches (no interpolation that would break the static byte-match).
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(colorIdx);
  } else {
    rgb = paletteRGB(colorIdx);
  }

  outColor = vec4(rgb, 1.0);
}
