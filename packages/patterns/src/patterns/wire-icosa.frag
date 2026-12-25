// =============================================================================
//   wire-icosa — spinning wireframe-projected icosahedron (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_spinPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both rotate the 12 golden-ratio verts by u_spinPhase,
//     project, and bucket the min of 30 edge distances with the same hard step().

// Tile size in pixels = BASE_TILE / granularity.
uniform float u_tile;
// Projected solid size in pixels = BASE_SOLID * granularity.
uniform float u_solid;
// Edge half-width (glow radius) in pixels = lineWidth slider (def 2.2).
uniform float u_lineWidth;
// Camera Z distance for the perspective divide = camZ slider (def 3.0).
uniform float u_camZ;
// Already-modulated spin phase in radians. Neutral = 0 -> static output.
uniform float u_spinPhase;

// Golden ratio (1+sqrt(5))/2 — icosahedron vertex coordinate constant.
const float WIC_PHI = 1.61803398874989484820;

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

vec3 spin3(vec3 p, float ph) {
  vec2 xz = rot2(ph) * vec2(p.x, p.z);
  p.x = xz.x; p.z = xz.y;
  vec2 yz = rot2(ph * 0.7) * vec2(p.y, p.z);
  p.y = yz.x; p.z = yz.y;
  return p;
}

vec2 proj(vec3 p) {
  return p.xy / (u_camZ - p.z);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 cell = mod(fragCoord, u_tile) - 0.5 * u_tile;

  float P = WIC_PHI;
  // 12 icosahedron vertices (cyclic perms of (0, ±1, ±φ)).
  vec3 v[12];
  v[0]  = vec3( 0.0,  1.0,  P);
  v[1]  = vec3( 0.0,  1.0, -P);
  v[2]  = vec3( 0.0, -1.0,  P);
  v[3]  = vec3( 0.0, -1.0, -P);
  v[4]  = vec3( 1.0,  P,  0.0);
  v[5]  = vec3( 1.0, -P,  0.0);
  v[6]  = vec3(-1.0,  P,  0.0);
  v[7]  = vec3(-1.0, -P,  0.0);
  v[8]  = vec3( P,  0.0,  1.0);
  v[9]  = vec3( P,  0.0, -1.0);
  v[10] = vec3(-P,  0.0,  1.0);
  v[11] = vec3(-P,  0.0, -1.0);

  vec2 p2d[12];
  for (int i = 0; i < 12; i++) {
    p2d[i] = proj(spin3(v[i], u_spinPhase)) * u_solid;
  }

  // 30 edges (squared edge length == 4 between adjacent verts).
  int e0[30]; int e1[30];
  e0[0]=0;  e1[0]=2;  e0[1]=0;  e1[1]=4;  e0[2]=0;  e1[2]=6;
  e0[3]=0;  e1[3]=8;  e0[4]=0;  e1[4]=10; e0[5]=1;  e1[5]=3;
  e0[6]=1;  e1[6]=4;  e0[7]=1;  e1[7]=6;  e0[8]=1;  e1[8]=9;
  e0[9]=1;  e1[9]=11; e0[10]=2; e1[10]=5; e0[11]=2; e1[11]=7;
  e0[12]=2; e1[12]=8; e0[13]=2; e1[13]=10; e0[14]=3; e1[14]=5;
  e0[15]=3; e1[15]=7; e0[16]=3; e1[16]=9; e0[17]=3; e1[17]=11;
  e0[18]=4; e1[18]=6; e0[19]=4; e1[19]=8; e0[20]=4; e1[20]=9;
  e0[21]=5; e1[21]=7; e0[22]=5; e1[22]=8; e0[23]=5; e1[23]=9;
  e0[24]=6; e1[24]=10; e0[25]=6; e1[25]=11; e0[26]=7; e1[26]=10;
  e0[27]=7; e1[27]=11; e0[28]=8; e1[28]=9; e0[29]=10; e1[29]=11;

  float d = 1e9;
  for (int i = 0; i < 30; i++) {
    d = min(d, segDist(cell, p2d[e0[i]], p2d[e1[i]]));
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
