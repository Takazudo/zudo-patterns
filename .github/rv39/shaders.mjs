import fs from 'node:fs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

// Compilation body and vertex shader copied verbatim from
// scripts/lib/compile-shaders.mjs at the reviewed base. No launcher imported.

export const VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = (a_position + 1.0) * 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/** Runs in the page. Its source text is copied there, so it uses nothing from outside. */
function compileAll({ vertexShader, shaders }) {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return { error: 'Chrome has no WebGL2' };
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const vertex = compile(gl.VERTEX_SHADER, vertexShader);
  const failures = [];
  for (const { name, source } of shaders) {
    const fragment = compile(gl.FRAGMENT_SHADER, source);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      failures.push({ name, log: gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program) || 'no message' });
    }
    gl.deleteShader(fragment);
    gl.deleteProgram(program);
  }
  if (gl.isContextLost()) return { error: 'The WebGL2 context was lost' };
  return { compiled: shaders.length, failures };
}
export async function shaders(browser){
 const ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
 try{
  const page=await ctx.newPage()
  const {assembleShader,libModules,PATTERN_SHADER_INCLUDES:includes}=await import(resolve('head/packages/sdk/dist/glsl.js'))
  const {patternRegistry}=await import(resolve('head/packages/patterns/dist/index.js'))
  const assemble=userSource=>assembleShader({userSource,libModules,includes})
  const run=async list=>{
    const result=await page.evaluate(compileAll,{vertexShader:VERTEX_SHADER,shaders:list})
    assert(!result.error,result.error)
    assert.equal(result.compiled,list.length)
    return result
  }
  const controls=await run([
   {name:'correct',source:assemble('void main() { outColor = vec4(v_uv, 0.0, 1.0); }')},
   {name:'faulty',source:assemble('void main() { outColor = vec3(notDeclared); }')}
  ])
  assert.deepEqual(controls.failures.map(x=>x.name),['faulty'])
  const list=[]
  for(const p of patternRegistry)if(p.gpu)list.push({name:p.name,source:assemble(await p.gpu.loadFragSource())})
  const names=new Set(list.map(x=>x.name))
  assert.equal(names.size,564)
  assert.equal(list.length,564)
  for(const file of fs.readdirSync('head/packages/patterns/src',{recursive:true}))
   if(file.endsWith('.frag'))assert(names.has(file.split('/').pop().slice(0,-5)),file)
  const report=await run(list)
  fs.writeFileSync('proof/shaders.json',JSON.stringify({controls,report,names:[...names]}))
  assert.deepEqual(report.failures,[])
 }finally{await ctx.close()}
}
