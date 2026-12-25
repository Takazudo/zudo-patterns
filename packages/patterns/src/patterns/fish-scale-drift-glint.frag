// =============================================================================
//   fish-scale-drift-glint — drifting fish-scale rows + sweeping glint (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. PALETTE_SIZE/
//   paletteRGB from palette.glsl; patternFragCoord() from transform.glsl.
//
//   NO TIME MATH — motion from host-resolved u_driftPhase. At u_modActive==0.0
//   the GPU hard-buckets the radial ramp (floor) so it byte-matches CPU
//   generate(); the modulated branch smooths the glint.

uniform float u_radius;       // scale radius px (= BASE_RADIUS / granularity)
uniform float u_driftPhase;   // host-resolved horizontal glint drift px; neutral 0
uniform float u_shadeRings;   // radial shading rings per scale
uniform float u_glintWidth;   // half-width of the glint band px
uniform float u_glintGain;    // glint brightness boost

void main() {
  vec2 fragCoord = patternFragCoord();

  float rowH = u_radius;
  float colW = u_radius * 2.0;

  float bestCx = 0.0;
  float bestCy = 0.0;
  float bestD = 1.0e20;
  for (int dr = 0; dr <= 1; dr++) {
    float row = floor(fragCoord.y / rowH) - float(dr);
    float cy = row * rowH;
    float xOff = (mod(row, 2.0) == 0.0) ? 0.0 : u_radius;
    float col = floor((fragCoord.x - xOff) / colW + 0.5);
    float cx = col * colW + xOff;
    vec2 d = fragCoord - vec2(cx, cy);
    float dd = dot(d, d);
    if (dd < bestD) {
      bestD = dd;
      bestCx = cx;
      bestCy = cy;
    }
  }

  float dist = sqrt(bestD) / u_radius;
  float ramp = min(1.0, dist);
  float ringRaw = (1.0 - ramp) * u_shadeRings;
  float ring = min(u_shadeRings - 1.0, floor(ringRaw));
  int paletteIdx = 1 + (int(ring) - (int(ring) / (PALETTE_SIZE - 1)) * (PALETTE_SIZE - 1));
  paletteIdx = clamp(paletteIdx, 1, PALETTE_SIZE - 1);

  // Glint sweep — mirror the CPU mod()-based wrap about the canvas center.
  float gx = mod(mod(fragCoord.x - u_driftPhase, u_resolution.x) + u_resolution.x, u_resolution.x);
  float center = u_resolution.x * 0.5;
  float glintDist = abs(gx - center);

  float glint;
  if (u_modActive == 0.0) {
    glint = (glintDist < u_glintWidth) ? u_glintGain * (1.0 - glintDist / u_glintWidth) : 0.0;
  } else {
    // Smoother glint for animation.
    glint = (glintDist < u_glintWidth)
      ? u_glintGain * smoothstep(0.0, 1.0, 1.0 - glintDist / u_glintWidth)
      : 0.0;
  }

  vec3 rgb;
  if (dist <= 1.0) {
    vec3 fg = paletteRGB(paletteIdx);
    rgb = min(vec3(1.0), fg + vec3(glint));
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
