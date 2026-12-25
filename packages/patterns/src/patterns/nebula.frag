// =============================================================================
//   nebula — GPU port of packages/patterns/src/patterns/nebula.ts
// =============================================================================
//
//   Multi-octave fbm nebula. The sample space ROTATES by the modulatable
//   `phase` param (an angle → seamless loop) and a second ridged fbm layer adds
//   bright filaments. A rich fg ramp colours the cloud over a dark bg. The
//   shader contains NO time math.
//
//   The loader prepends the standard lib chunks (precision, uniforms,
//   transform, hash, noise2d, fbm, palette); this file must NOT redeclare
//   them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (scale) read their DEFAULT on the GPU,
//        whereas the CPU path seed-randomizes them. Per-seed variety on the
//        GPU comes from u_seed below.
//     2. The colour ramp blends in LINEAR space here (gamma-correct) but the
//        CPU mirror blends in sRGB byte space for speed. Visually matching.

uniform float u_scale;         // nebula scale
uniform float u_octaves;       // fbm octave count (cloud richness)
uniform float u_filaments;     // filament-layer weight
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser

const float TWO_PI = 6.28318530717958647692;

// Cyclic colour ramp over the 7 foreground palette slots (indices 1..7).
vec3 rampColor(float t) {
  float ft = fract(t) * 7.0;
  int i = int(floor(ft));
  float f = fract(ft);
  vec3 a = paletteRGB(1 + (i % 7));
  vec3 b = paletteRGB(1 + ((i + 1) % 7));
  return linearToSrgb(mix(srgbToLinear(a), srgbToLinear(b), f));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float k = (u_scale * 1.5) / u_granularity;
  float seedPhase = u_seed * TWO_PI;

  // Rotate the sample space by phase → seamless loop.
  float ca = cos(u_phase);
  float sa = sin(u_phase);

  float px0 = (fragCoord.x / minDim - 0.5) * k;
  float py0 = (fragCoord.y / minDim - 0.5) * k;
  float px = px0 * ca - py0 * sa + seedPhase;
  float py = px0 * sa + py0 * ca;

  float cloud = fbm(vec2(px, py), u_octaves);
  cloud = cloud * 0.5 + 0.5;

  float fil = abs(fbm(vec2(px * 2.3 + 11.0, py * 2.3 - 7.0), 4));
  float filament = pow(1.0 - fil, 4.0) * u_filaments;

  float dens = min(1.0, cloud + filament);
  dens = dens * dens;

  float t = cloud + filament * 0.5;
  vec3 cloudColor = rampColor(t);
  vec3 bg = paletteRGB(0);

  vec3 rgb = mix(bg, cloudColor, dens);
  outColor = vec4(rgb, 1.0);
}
