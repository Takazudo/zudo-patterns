// =============================================================================
//   clamshell-fan-pulse — radiating clamshell fan ribs + radial pulse (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. PALETTE_SIZE/
//   paletteRGB from palette.glsl; patternFragCoord() from transform.glsl.
//
//   NO TIME MATH — motion from host-resolved u_pulsePhase. At u_modActive==0.0
//   the GPU hard floor()-buckets ribs and pulse so it byte-matches CPU
//   generate(); the modulated branch smooths the pulse darkening.

uniform float u_cell;        // clamshell cell px (= BASE_CELL / granularity)
uniform float u_pulsePhase;  // host-resolved radial pulse phase px; neutral 0
uniform float u_fanRibs;     // angular fan ribs per shell
uniform float u_pulseBand;   // radial pulse band width px
uniform float u_pulseDepth;  // pulse darkening depth

const float CF_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  float ci = floor(fragCoord.x / u_cell);
  float ri = floor(fragCoord.y / u_cell);
  float baseX = ci * u_cell + u_cell * 0.5;
  float baseY = ri * u_cell + u_cell;
  float dx = fragCoord.x - baseX;
  float dy = baseY - fragCoord.y; // up positive
  float radius = sqrt(dx * dx + dy * dy);

  vec3 bg = paletteRGB(0);
  vec3 rgb;

  if (dy >= 0.0 && radius <= u_cell) {
    float ang = atan(dy, dx); // (0, π)
    float ribRaw = floor((ang / CF_PI) * u_fanRibs);
    int ribMod = PALETTE_SIZE - 1;
    int rib = int(mod(mod(ribRaw, float(ribMod)) + float(ribMod), float(ribMod)));
    int colorIdx = 1 + int(mod(float(rib) + ci + ri, float(ribMod)));
    colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

    float ringR = mod(mod(radius - u_pulsePhase, u_pulseBand) + u_pulseBand, u_pulseBand);
    float halfBand = u_pulseBand * 0.5;

    float pulse;
    if (u_modActive == 0.0) {
      pulse = (ringR < halfBand) ? u_pulseDepth * (1.0 - ringR / halfBand) : 0.0;
    } else {
      pulse = (ringR < halfBand)
        ? u_pulseDepth * smoothstep(0.0, 1.0, 1.0 - ringR / halfBand)
        : 0.0;
    }
    float shade = 1.0 - pulse;
    rgb = paletteRGB(colorIdx) * shade;
  } else {
    rgb = bg;
  }

  outColor = vec4(rgb, 1.0);
}
