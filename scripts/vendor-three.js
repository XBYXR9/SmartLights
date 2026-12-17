// Copies the parts of three.js SmartLights uses into app/vendor/three,
// rewriting `from 'three'` imports so they work without a bundler.
// Run after updating three:  node scripts/vendor-three.js
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', 'node_modules', 'three');
const out = path.join(__dirname, '..', 'app', 'vendor', 'three');
const files = {
  'build/three.module.js': 'three.module.js',
  'build/three.core.js': 'three.core.js',
  'examples/jsm/postprocessing/EffectComposer.js': 'addons/postprocessing/EffectComposer.js',
  'examples/jsm/postprocessing/RenderPass.js': 'addons/postprocessing/RenderPass.js',
  'examples/jsm/postprocessing/UnrealBloomPass.js': 'addons/postprocessing/UnrealBloomPass.js',
  'examples/jsm/postprocessing/OutputPass.js': 'addons/postprocessing/OutputPass.js',
  'examples/jsm/postprocessing/ShaderPass.js': 'addons/postprocessing/ShaderPass.js',
  'examples/jsm/postprocessing/MaskPass.js': 'addons/postprocessing/MaskPass.js',
  'examples/jsm/postprocessing/Pass.js': 'addons/postprocessing/Pass.js',
  'examples/jsm/shaders/CopyShader.js': 'addons/shaders/CopyShader.js',
  'examples/jsm/shaders/LuminosityHighPassShader.js': 'addons/shaders/LuminosityHighPassShader.js',
  'examples/jsm/shaders/OutputShader.js': 'addons/shaders/OutputShader.js',
};
fs.rmSync(out, { recursive: true, force: true });
for (const [from, to] of Object.entries(files)) {
  let code = fs.readFileSync(path.join(src, from), 'utf8');
  const depth = to.split('/').length - 1;
  const rel = (depth ? '../'.repeat(depth) : './') + 'three.module.js';
  code = code.replace(/from\s+'three'/g, `from '${rel}'`);
  fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true });
  fs.writeFileSync(path.join(out, to), code);
}
fs.copyFileSync(path.join(src, 'LICENSE'), path.join(out, 'LICENSE'));
console.log('three.js', require(path.join(src, 'package.json')).version, 'copied to app/vendor/three');
