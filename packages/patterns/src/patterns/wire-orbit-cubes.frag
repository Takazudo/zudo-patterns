// =============================================================================
//   wire-orbit-cubes — small cubes orbiting a center, wireframe (animated)
//   Batch 34 wireframe projected solids
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. helpers2 provides rot2(). The `transform` chunk provides
//   patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_orbitPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both place N small cubes on a tilted orbit, rotate the
//     orbit + each cube by u_orbitPhase, project, and bucket the min edge
//     distance with hard step().

// Tile size in pixels = BASE_TILE / granularity.
uniform float u_tile;
// Projected scene size in pixels = BASE_SOLID * granularity.
uniform float u_solid;
// Edge half-width (glow radius) in pixels = lineWidth slider (def 2.2).
uniform float u_lineWidth;
// Camera Z distance for the perspective divide = camZ slider (def 4.0).
uniform float u_camZ;
// Orbit-plane tilt about X (radians) = tilt slider (def 0.6).
uniform float u_tilt;
// Orbit radius (unit space) = orbitRadius slider (def 1.0).
uniform float u_orbitRadius;
// Half-extent of each small cube (unit space) = cubeSize slider (def 0.28).
uniform float u_cubeSize;
// Number of cubes on the orbit = cubeCount slider (def 4). Caps the cube loop.
uniform float u_cubeCount;
// Already-modulated orbit phase in radians. Neutral = 0 -> static output.
uniform float u_orbitPhase;

const float WOQ_PI = 3.14159265358979323846;
const int WOQ_MAX_CUBES = 8;    // loop cap; active cubes = int(u_cubeCount)

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

vec2 proj(vec3 p) {
  return p.xy / (u_camZ - p.z);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 cell = mod(fragCoord, u_tile) - 0.5 * u_tile;

  // Unit cube corners.
  vec3 cv[8];
  cv[0] = vec3(-1.0, -1.0, -1.0);
  cv[1] = vec3( 1.0, -1.0, -1.0);
  cv[2] = vec3( 1.0,  1.0, -1.0);
  cv[3] = vec3(-1.0,  1.0, -1.0);
  cv[4] = vec3(-1.0, -1.0,  1.0);
  cv[5] = vec3( 1.0, -1.0,  1.0);
  cv[6] = vec3( 1.0,  1.0,  1.0);
  cv[7] = vec3(-1.0,  1.0,  1.0);

  int e0[12]; int e1[12];
  e0[0]=0; e1[0]=1; e0[1]=1; e1[1]=2; e0[2]=2; e1[2]=3; e0[3]=3; e1[3]=0;
  e0[4]=4; e1[4]=5; e0[5]=5; e1[5]=6; e0[6]=6; e1[6]=7; e0[7]=7; e1[7]=4;
  e0[8]=0; e1[8]=4; e0[9]=1; e1[9]=5; e0[10]=2; e1[10]=6; e0[11]=3; e1[11]=7;

  float d = 1e9;
  float two = 2.0 * WOQ_PI;
  int activeCubes = int(floor(u_cubeCount + 0.5));

  for (int c = 0; c < WOQ_MAX_CUBES; c++) {
    if (c >= activeCubes) break;
    // Orbit angle for this cube (evenly spaced + global orbit phase).
    float oa = two * float(c) / u_cubeCount + u_orbitPhase;
    // Orbit position in the XZ plane, then tilt about X.
    vec3 center = vec3(u_orbitRadius * cos(oa), 0.0, u_orbitRadius * sin(oa));
    vec2 cyz = rot2(u_tilt) * vec2(center.y, center.z);
    center.y = cyz.x; center.z = cyz.y;

    // Project this cube's 8 corners (small cube self-spins by orbitPhase).
    vec2 p2d[8];
    for (int i = 0; i < 8; i++) {
      vec3 p = cv[i] * u_cubeSize;
      vec2 xz = rot2(u_orbitPhase) * vec2(p.x, p.z);
      p.x = xz.x; p.z = xz.y;
      p += center;
      p2d[i] = proj(p) * u_solid;
    }
    for (int i = 0; i < 12; i++) {
      d = min(d, segDist(cell, p2d[e0[i]], p2d[e1[i]]));
    }
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard step, must match CPU generate() exactly.
    float on = step(d, u_lineWidth);
    rgb = mix(bg, paletteRGB(1), on);
  } else {
    // Animated branch — smooth neon glow falloff.
    float glow = 1.0 - smoothstep(0.0, u_lineWidth * 2.0, d);
    rgb = mix(bg, paletteRGB(1), glow);
  }

  outColor = vec4(rgb, 1.0);
}
