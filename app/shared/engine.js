/*
 * SmartLights render engine (three.js / WebGL).
 *
 * Every surface is a mesh drawn on the graphics card. Its 4 corners are placed
 * with a perspective "corner pin": a homography in the vertex shader, with the
 * w coordinate set so textures stay perspective-correct.
 * GPU effects are GLSL shaders; other effects draw on a 2D canvas that is
 * uploaded as a texture. The whole picture then gets a bloom (glow) pass.
 *
 * Used by the control window preview, the projector output and the phone remote.
 */
import * as THREE from '../vendor/three/three.module.js';
import { EffectComposer } from '../vendor/three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../vendor/three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../vendor/three/addons/postprocessing/OutputPass.js';

const FX = window.SLEffects;
const SVGNS = 'http://www.w3.org/2000/svg';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Keep our colors exactly as picked (no automatic color-space conversions).
THREE.ColorManagement.enabled = false;

// ---------------------------------------------------------------- math
function solve(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let max = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[max][i])) max = r;
    [A[i], A[max]] = [A[max], A[i]];
    [b[i], b[max]] = [b[max], b[i]];
    const piv = A[i][i];
    if (Math.abs(piv) < 1e-12) return null;
    for (let r = i + 1; r < n; r++) {
      const f = A[r][i] / piv;
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
    x[i] = s / A[i][i];
  }
  return x;
}

// 3x3 homography (row-major array of 9) mapping the unit square onto 4 points.
function homography(dst) {
  const src = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]); b.push(v);
  }
  const h = solve(A, b);
  if (!h || h.some((v) => !isFinite(v))) return null;
  const m = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  // keep w positive at the corners so the GPU doesn't clip the shape away
  const w = src.map(([x, y]) => m[6] * x + m[7] * y + 1);
  if (w.every((v) => v < 0)) for (let i = 0; i < 9; i++) m[i] = -m[i];
  return m;
}

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}
function applyH(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

function pointInPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const rgbCache = new Map();
function hexToVec(hex) {
  let v = rgbCache.get(hex);
  if (v) return v;
  let h = String(hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  v = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  rgbCache.set(hex, v);
  return v;
}

// ---------------------------------------------------------------- shaders
const VERT = /* glsl */`
attribute vec2 quv;
uniform mat3 uH;
uniform vec2 uView;
varying vec2 vUv;
void main() {
  vUv = quv;
  vec3 p = uH * vec3(quv, 1.0);
  vec2 ndc = vec2(p.x / p.z / uView.x * 2.0 - 1.0, 1.0 - p.y / p.z / uView.y * 2.0);
  gl_Position = vec4(ndc * p.z, 0.0, p.z);
}`;

const SHAPES = { quad: 0, ellipse: 1, triangle: 2, rounded: 3, custom: 4 };
const MAX_PTS = 32;
const USER_MARK = '// <<USER CODE>>';

// Used when a custom shader has a mistake: draw nothing instead of breaking the show.
const BROKEN = { id: 'broken', name: 'Broken shader', gpu: true, params: [], glsl: 'vec4 effect(vec2 uv, vec2 res, float t){ return vec4(0.0); }' };

function fragFor(fx) {
  const decl = fx.params
    .filter((p) => ['range', 'bool', 'select', 'color'].includes(p.type))
    .map((p) => `uniform ${p.type === 'color' ? 'vec3' : 'float'} p_${p.key};`)
    .join('\n');
  const body = fx.glsl || 'vec4 effect(vec2 uv, vec2 res, float t){ return texture2D(uTex, uv); }';
  return /* glsl */`
precision highp float;
varying vec2 vUv;
uniform float uTime;
uniform vec2 uRes;
uniform float uLevel;
uniform float uBeat;
uniform float uBands[16];
uniform float uAlpha;
uniform float uShape;
uniform float uFeather;
uniform float uRot;
uniform float uFlip;
uniform sampler2D uTex;
uniform vec2 uPts[${MAX_PTS}];
uniform float uNPts;
${decl}
${FX.GLSL_LIB}
${USER_MARK}
${body}
// signed distance (in pixels) to the custom outline: negative inside
float polyDist(vec2 px, vec2 res) {
  float d = 1e9;
  bool inside = false;
  for (int i = 0; i < ${MAX_PTS}; i++) {
    if (float(i) >= uNPts) break;
    vec2 a = uPts[i] * res;
    vec2 b = (float(i + 1) >= uNPts) ? uPts[0] * res : uPts[i + 1] * res;
    vec2 e = b - a, w = px - a;
    vec2 q = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
    d = min(d, dot(q, q));
    if ((a.y > px.y) != (b.y > px.y) && px.x < (b.x - a.x) * (px.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return (inside ? -1.0 : 1.0) * sqrt(d);
}
float shapeMask(vec2 uv, vec2 res) {
  float m = 1.0;
  if (uShape > 3.5) {
    float d = polyDist(uv * res, res);
    float f = uFeather * min(res.x, res.y);
    return 1.0 - smoothstep(-0.8 - f, 0.8, d);
  }
  if (uShape > 0.5 && uShape < 1.5) {
    float d = length((uv - 0.5) * 2.0);
    float w = fwidth(d) * 0.75 + 1e-4;
    m = 1.0 - smoothstep(1.0 - w, 1.0 + w, d);
  } else if (uShape > 1.5 && uShape < 2.5) {
    vec2 px = uv * res;
    vec2 a = vec2(0.5 * res.x, 0.0), b = vec2(res.x, res.y), c = vec2(0.0, res.y);
    vec2 n1 = normalize(vec2(b.y - a.y, a.x - b.x));
    vec2 n2 = normalize(vec2(a.y - c.y, c.x - a.x));
    float d = max(max(dot(px - a, n1), dot(px - c, n2)), px.y - res.y);
    m = 1.0 - smoothstep(-0.8, 0.8, d);
  } else if (uShape > 2.5) {
    float r = min(res.x, res.y) * 0.12;
    vec2 q = abs((uv - 0.5) * res) - (res * 0.5 - r);
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    m = 1.0 - smoothstep(-0.8, 0.8, d);
  }
  if (uFeather > 0.0) {
    float e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    m *= smoothstep(0.0, uFeather, e);
  }
  return m;
}
void main() {
  vec2 uv = vUv;
  vec2 cuv = uv;
  vec2 cres = uRes;
  if (uRot > 0.5 && uRot < 1.5) { cuv = vec2(uv.y, 1.0 - uv.x); cres = uRes.yx; }
  else if (uRot > 1.5 && uRot < 2.5) { cuv = 1.0 - uv; }
  else if (uRot > 2.5) { cuv = vec2(1.0 - uv.y, uv.x); cres = uRes.yx; }
  if (uFlip > 0.5) cuv.x = 1.0 - cuv.x;
  vec4 c = effect(cuv, cres, uTime);
  float a = clamp(c.a, 0.0, 1.0) * shapeMask(uv, uRes) * uAlpha;
  gl_FragColor = vec4(c.rgb * a, a);
}`;
}

function blendFor(material, blend) {
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  if (blend === 'lighter') { material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneFactor; }
  else if (blend === 'screen') { material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcColorFactor; }
  else if (blend === 'multiply') { material.blendSrc = THREE.DstColorFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor; }
  else { material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor; }
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  material.needsUpdate = true;
}

function makeMaterial(fx, shared) {
  const uniforms = {
    uH: shared.uH,
    uView: shared.uView,
    uTime: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
    uLevel: shared.uLevel,
    uBeat: shared.uBeat,
    uBands: shared.uBands,
    uAlpha: { value: 1 },
    uShape: { value: 0 },
    uFeather: { value: 0 },
    uRot: { value: 0 },
    uFlip: { value: 0 },
    uTex: { value: null },
    uPts: { value: Array.from({ length: MAX_PTS }, () => new THREE.Vector2()) },
    uNPts: { value: 0 },
  };
  for (const p of fx.params) {
    if (p.type === 'color') uniforms['p_' + p.key] = { value: new THREE.Vector3() };
    else if (['range', 'bool', 'select'].includes(p.type)) uniforms['p_' + p.key] = { value: 0 };
  }
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: fragFor(fx),
    transparent: true,
    depthTest: false,
    depthWrite: false,
    premultipliedAlpha: true,
    side: THREE.DoubleSide, // corners can be dragged into any winding order
  });
}

function setParamUniforms(material, fx, params) {
  const u = material.uniforms;
  for (const p of fx.params) {
    const k = 'p_' + p.key;
    if (!u[k]) continue;
    const v = params[p.key];
    if (p.type === 'color') { const c = hexToVec(v); u[k].value.set(c[0], c[1], c[2]); }
    else if (p.type === 'bool') u[k].value = v ? 1 : 0;
    else if (p.type === 'select') {
      const i = p.options.findIndex((o) => (typeof o === 'object' ? o.value : o) === v);
      u[k].value = i < 0 ? 0 : i;
    } else u[k].value = +v || 0;
  }
}

// ---------------------------------------------------------------- checking user shaders
// Compiles a custom shader once on the small preview renderer and returns
// { ok, errors: [{ line, msg }] } with line numbers counted in the user's own code.
const checkCache = new Map();
function checkShader(def) {
  const key = def.glsl + '|' + def.params.map((p) => p.type + p.key).join(',');
  if (checkCache.has(key)) return checkCache.get(key);
  const result = { ok: true, errors: (def.paramErrors || []).slice() };
  let T;
  try { T = thumbRenderer(32, 20); } catch (e) { return result; }
  if (!/\bvec4\s+effect\s*\(/.test(def.glsl)) {
    result.ok = false;
    result.errors.push({ line: 0, msg: 'Your code needs a function: vec4 effect(vec2 uv, vec2 res, float t) { ... }' });
  } else {
    const material = makeMaterial(def, Object.assign({ uH: T.uH }, T.shared));
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(QUAD, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
    T.renderer.debug.onShaderError = (gl, program, vs, fs) => {
      result.ok = false;
      const src = (gl.getShaderSource(fs) || '').split('\n');
      const mark = src.findIndex((l) => l.includes(USER_MARK)) + 1; // first user line, 0-based
      const log = (gl.getShaderInfoLog(fs) || '') + '\n' + (gl.getProgramInfoLog(program) || '');
      for (const raw of log.split('\n')) {
        const m = raw.match(/ERROR:\s*\d+:(\d+):\s*(.*)/);
        if (m) {
          const line = +m[1] - mark; // three's line numbers start at 1
          result.errors.push({ line: line >= 1 ? line : 0, msg: m[2].trim() });
        } else if (raw.trim() && !/^\s*$/.test(raw) && !/warning/i.test(raw) && result.errors.length < 1) {
          result.errors.push({ line: 0, msg: raw.trim() });
        }
      }
      if (!result.errors.length) result.errors.push({ line: 0, msg: 'The shader did not compile.' });
    };
    try { T.renderer.render(scene, T.camera); } catch (e) { result.ok = false; result.errors.push({ line: 0, msg: String(e.message || e) }); }
    T.renderer.debug.onShaderError = null;
    material.dispose();
  }
  if (checkCache.size > 200) checkCache.clear();
  checkCache.set(key, result);
  return result;
}

// The effect to actually draw: user shaders with mistakes draw nothing.
function resolveFx(effect) {
  const fx = typeof effect === 'object' && effect ? effect : FX.get(effect);
  if (fx.custom) {
    if (!fx.check) fx.check = checkShader(fx);
    if (!fx.check.ok) return BROKEN;
  }
  return fx;
}

// One quad: 4 corners with "quv" = position in the unit square (TL, TR, BR, BL).
function makeQuadGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
  g.setAttribute('quv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}
const QUAD = makeQuadGeometry();

const QUALITY = {
  low: { ratio: 0.6, canvas: 700 },
  high: { ratio: 1, canvas: 1400 },
  ultra: { ratio: 2, canvas: 2048 },
};

// =====================================================================
class Engine {
  constructor(container, opts = {}) {
    this.opts = Object.assign({
      interactive: false,
      quality: 1,          // extra multiplier (phone uses less)
      maxSize: 2048,
      onCorners: null,
      onPoints: null,
      onSelect: null,
      labels: true,
    }, opts);
    this.container = container;
    this.project = null;
    this.audio = { level: 0, bands: new Array(16).fill(0), beat: 0 };
    this.surfaces = new Map();
    this.selected = null;
    this.selectedCorner = null;
    this.editing = !!this.opts.interactive;
    this.showOutlines = false;
    this.drag = null;
    this.override = null;
    this.master = 1;
    this.running = false;
    this.last = performance.now();
    this.frameCount = 0;

    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    Object.assign(container.style, { overflow: 'hidden', background: '#000' });
    container.classList.add('sl-stage');

    // --- three.js setup
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch (e) {
      this.fail(e);
      return;
    }
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.canvas = this.renderer.domElement;
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block', pointerEvents: 'none' });
    container.appendChild(this.canvas);
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); console.warn('SmartLights: graphics context lost'); });

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.view = { value: new THREE.Vector2(1, 1) };
    this.shared = {
      uView: this.view,
      uLevel: { value: 0 },
      uBeat: { value: 0 },
      uBands: { value: new Array(16).fill(0) },
    };

    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.5, 0.4, 0.72); // only bright light glows
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.qualityKey = null;

    // --- overlay for outlines + handles
    this.svg = document.createElementNS(SVGNS, 'svg');
    Object.assign(this.svg.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', overflow: 'visible', touchAction: 'none' });
    container.appendChild(this.svg);

    this.size = { w: container.clientWidth || 1, h: container.clientHeight || 1 };
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
    this.bindPointer();
  }

  // Graphics (WebGL) could not start: explain, and let the desktop app retry in software mode.
  fail(err) {
    this.failed = true;
    console.error('SmartLights: WebGL failed', err);
    const msg = document.createElement('div');
    Object.assign(msg.style, { position: 'absolute', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '20px', color: '#ffb3c0', font: '14px system-ui, sans-serif', lineHeight: '1.6' });
    msg.innerHTML = '<div><b>The graphics card could not start (WebGL).</b><br>Update your graphics driver, or in the desktop app use<br><i>Help → Use software graphics</i>.</div>';
    this.container.appendChild(msg);
    this.size = { w: 1, h: 1 };
    if (window.slapi && window.slapi.gpuFailed) window.slapi.gpuFailed();
  }

  // ---------- public API ----------
  setProject(p) {
    FX.setCustom(p.customEffects);
    if (this.failed) { this.project = p; return; }
    const prev = this.project;
    this.project = p;
    this.applyQuality();
    const ids = new Set(p.surfaces.map((s) => s.id));
    for (const [id, rt] of this.surfaces) if (!ids.has(id)) this.removeSurface(rt);
    p.surfaces.forEach((s, i) => {
      let rt = this.surfaces.get(s.id);
      if (!rt) rt = this.createSurface(s);
      rt.index = i;
      this.syncSurface(rt, s, !prev);
    });
    if (this.selected && !ids.has(this.selected)) this.select(null);
    this.drawOverlay();
  }

  setAudio(a) { if (a) this.audio = a; }
  setEditing(on) { this.editing = !!on; this.drawOverlay(); }
  setShowOutlines(on) { this.showOutlines = !!on; this.drawOverlay(); }

  select(id, corner = null) {
    this.selected = id;
    this.selectedCorner = corner;
    if (!this.failed) this.drawOverlay();
    if (this.opts.onSelect) this.opts.onSelect(id);
  }

  start() {
    if (this.running || this.failed) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      this.frame(now);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() { this.running = false; cancelAnimationFrame(this.raf); }

  destroy() {
    this.stop();
    if (this.failed) { this.container.innerHTML = ''; return; }
    this.ro.disconnect();
    for (const rt of this.surfaces.values()) this.removeSurface(rt);
    this.composer.dispose();
    this.renderer.dispose();
    this.container.innerHTML = '';
  }

  nudge(dx, dy) {
    if (this.failed) return;
    const s = this.currentSurface();
    if (!s || s.locked) return;
    const nx = dx / this.size.w, ny = dy / this.size.h;
    const corners = s.corners.map((c, i) => (this.selectedCorner == null || this.selectedCorner === i ? [c[0] + nx, c[1] + ny] : c.slice()));
    this.applyCorners(s.id, corners, true);
  }

  selectNextCorner() {
    if (!this.selected) return;
    this.selectedCorner = this.selectedCorner == null ? 0 : this.selectedCorner === 3 ? null : this.selectedCorner + 1;
    this.drawOverlay();
  }

  // ---------- quality ----------
  qualitySettings() {
    const q = QUALITY[(this.project && this.project.global.quality) || 'high'] || QUALITY.high;
    return { ratio: Math.min(q.ratio, window.devicePixelRatio || 1) * this.opts.quality, canvas: Math.min(q.canvas, this.opts.maxSize) * Math.min(1, this.opts.quality * 1.2) };
  }

  applyQuality() {
    const q = this.qualitySettings();
    const key = q.ratio + '|' + q.canvas;
    if (key === this.qualityKey) return;
    this.qualityKey = key;
    this.renderer.setPixelRatio(q.ratio);
    this.composer.setPixelRatio(q.ratio);
    this.resize(true);
  }

  // ---------- surfaces ----------
  currentSurface() {
    if (!this.project || !this.selected) return null;
    return this.project.surfaces.find((s) => s.id === this.selected) || null;
  }

  createSurface(s) {
    const rt = { id: s.id, layers: [], uH: { value: new THREE.Matrix3() }, res: [1, 1], key: '', surface: s, alpha: 1, index: 0 };
    this.surfaces.set(s.id, rt);
    return rt;
  }

  removeSurface(rt) {
    for (const l of rt.layers) this.disposeLayer(l);
    this.surfaces.delete(rt.id);
  }

  disposeLayer(l) {
    const fx = l.fx;
    if (fx.dispose) try { fx.dispose(l.state); } catch (e) { /* ignore */ }
    this.scene.remove(l.mesh);
    l.material.dispose();
    if (l.tex) l.tex.dispose();
  }

  makeLayer(rt, effect, params) {
    const fx = resolveFx(effect);
    const material = makeMaterial(fx, Object.assign({ uH: rt.uH }, this.shared));
    const mesh = new THREE.Mesh(QUAD, material);
    mesh.frustumCulled = false;
    const l = { effect, fx, params: FX.withDefaults(effect, params), raw: params, material, mesh, state: {}, time: 0, alpha: 0, target: 1 };
    // a new layer must know the shape's size now, not only when a corner moves
    if (rt.res) material.uniforms.uRes.value.set(rt.res[0], rt.res[1]);
    if (!fx.gpu) {
      l.canvas = document.createElement('canvas');
      l.ctx = l.canvas.getContext('2d');
      l.tex = new THREE.CanvasTexture(l.canvas);
      l.tex.flipY = false;
      l.tex.generateMipmaps = false;
      l.tex.minFilter = THREE.LinearFilter;
      l.tex.colorSpace = THREE.NoColorSpace;
      material.uniforms.uTex.value = l.tex;
      this.sizeCanvas(rt, l);
    }
    setParamUniforms(material, fx, l.params);
    this.scene.add(mesh);
    return l;
  }

  // canvas effects draw in the surface's own size (after "turn content")
  sizeCanvas(rt, l) {
    if (!l.canvas) return;
    const s = rt.surface;
    let [w, h] = rt.res;
    if (s.rotate === 90 || s.rotate === 270) [w, h] = [h, w];
    const ratio = this.qualitySettings().ratio;
    let cw = w * ratio, ch = h * ratio;
    const sc = Math.min(1, this.qualitySettings().canvas / Math.max(cw, ch));
    cw = Math.max(2, Math.round(cw * sc)); ch = Math.max(2, Math.round(ch * sc));
    if (Math.abs(cw - l.canvas.width) > 2 || Math.abs(ch - l.canvas.height) > 2) {
      l.canvas.width = cw; l.canvas.height = ch;
      // a new texture is needed when the size changes
      l.tex.dispose();
      l.tex = new THREE.CanvasTexture(l.canvas);
      l.tex.flipY = false;
      l.tex.generateMipmaps = false;
      l.tex.minFilter = THREE.LinearFilter;
      l.tex.colorSpace = THREE.NoColorSpace;
      l.material.uniforms.uTex.value = l.tex;
    }
  }

  syncSurface(rt, s, instant) {
    rt.surface = s;
    const g = this.project.global;
    const fade = g.crossfade;
    const effect = g.testPattern ? 'testcard' : s.effect;
    const params = g.testPattern ? {} : s.params;
    const top = rt.layers[rt.layers.length - 1];
    if (!top || top.effect !== effect || top.fx !== resolveFx(effect)) {
      const l = this.makeLayer(rt, effect, params);
      if (!top || instant || !fade || g.testPattern || top.effect === 'testcard') {
        for (const old of rt.layers) this.disposeLayer(old);
        rt.layers = [];
        l.alpha = 1;
      } else {
        for (const old of rt.layers) old.target = 0;
      }
      rt.layers.push(l);
    } else if (top.raw !== params) {
      top.raw = params;
      top.params = FX.withDefaults(effect, params);
      setParamUniforms(top.material, top.fx, top.params);
    }
    for (const l of rt.layers) {
      const u = l.material.uniforms;
      u.uShape.value = SHAPES[s.shape] || 0;
      if (s.shape === 'custom') this.setPoints(l, this.pointsOf(s));
      u.uFeather.value = s.feather;
      u.uRot.value = (s.rotate || 0) / 90;
      u.uFlip.value = s.flip ? 1 : 0;
      if (l.blend !== s.blend) { blendFor(l.material, s.blend); l.blend = s.blend; }
    }
    this.layout(rt);
  }

  pointsOf(s) {
    if (this.pointsOverride && this.pointsOverride.id === s.id) return this.pointsOverride.points;
    return s.points || [];
  }

  setPoints(l, pts) {
    const u = l.material.uniforms;
    const n = Math.min(MAX_PTS, pts.length);
    for (let i = 0; i < n; i++) u.uPts.value[i].set(pts[i][0], pts[i][1]);
    u.uNPts.value = n;
  }

  cornersOf(s) {
    if (this.override && this.override.id === s.id) return this.override.corners;
    return s.corners;
  }

  layout(rt) {
    const s = rt.surface;
    const W = this.size.w, H = this.size.h;
    const pts = this.cornersOf(s).map(([x, y]) => [x * W, y * H]);
    const key = pts.flat().map((v) => v.toFixed(2)).join(',') + '|' + s.rotate;
    if (key === rt.key) return;
    rt.key = key;
    const m = homography(pts);
    if (m) rt.uH.value.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    rt.res = [Math.max(4, d(pts[0], pts[1]), d(pts[3], pts[2])), Math.max(4, d(pts[0], pts[3]), d(pts[1], pts[2]))];
    for (const l of rt.layers) {
      l.material.uniforms.uRes.value.set(rt.res[0], rt.res[1]);
      this.sizeCanvas(rt, l);
    }
  }

  resize(force) {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    if (!force && w === this.size.w && h === this.size.h && this.sizedOnce) return;
    this.sizedOnce = true;
    this.size = { w, h };
    this.view.value.set(w, h);
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    for (const rt of this.surfaces.values()) { rt.key = ''; this.layout(rt); }
    this.drawOverlay();
  }

  // ---------- frame ----------
  frame(now) {
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (!this.project) return;
    const g = this.project.global;
    const target = g.blackout ? 0 : g.brightness;
    this.master += (target - this.master) * Math.min(1, dt * 8);
    if (Math.abs(target - this.master) < 0.002) this.master = target;
    this.canvas.style.opacity = this.master.toFixed(3);
    if (this.master <= 0.001 && g.blackout) return;

    const a = this.audio;
    this.shared.uLevel.value = a.level;
    this.shared.uBeat.value = a.beat;
    for (let i = 0; i < 16; i++) this.shared.uBands.value[i] = a.bands[i] || 0;

    this.bloom.strength = g.glow;
    this.bloom.radius = g.glowSize;
    this.bloom.enabled = g.glow > 0.01;

    const fadeRate = g.crossfade > 0 ? dt / g.crossfade : 1;
    for (const rt of this.surfaces.values()) {
      const s = rt.surface;
      rt.alpha += ((s.visible ? 1 : 0) - rt.alpha) * Math.min(1, dt * 10);
      let op = s.opacity * rt.alpha;
      if (s.audioReactive) op *= 0.15 + 0.85 * clamp(a.level * 1.5 + a.beat * 0.4, 0, 1);
      const hidden = rt.alpha < 0.003 && !s.visible;
      const sdt = dt * g.speed * s.speed;
      for (let i = rt.layers.length - 1; i >= 0; i--) {
        const l = rt.layers[i];
        l.alpha = l.target > l.alpha ? Math.min(1, l.alpha + fadeRate) : Math.max(0, l.alpha - fadeRate);
        if (l.target === 0 && l.alpha <= 0) { this.disposeLayer(l); rt.layers.splice(i, 1); continue; }
        l.mesh.visible = !hidden;
        l.mesh.renderOrder = rt.index * 10 + i;
        const u = l.material.uniforms;
        u.uAlpha.value = op * l.alpha;
        l.time += sdt;
        u.uTime.value = l.time;
        if (!hidden && l.canvas) this.drawCanvasLayer(rt, l, sdt);
      }
    }
    this.composer.render(dt);
    this.frameCount++;
  }

  drawCanvasLayer(rt, l, dt) {
    const ctx = l.ctx, w = l.canvas.width, h = l.canvas.height;
    ctx.save();
    if (!l.fx.persistent) ctx.clearRect(0, 0, w, h);
    try {
      l.fx.draw(ctx, w, h, l.time, l.params, { dt, audio: this.audio, state: l.state, surface: rt.surface, index: rt.index });
    } catch (e) {
      if (!l.errored) { console.error('Effect error', l.effect, e); l.errored = true; }
    }
    ctx.restore();
    l.tex.needsUpdate = true;
  }

  // ---------- overlay (outlines + handles) ----------
  drawOverlay() {
    if (this.failed) return;
    const svg = this.svg;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (!this.project) return;
    const show = this.editing || this.showOutlines;
    svg.style.pointerEvents = this.editing ? 'auto' : 'none';
    if (!show) return;
    const W = this.size.w, H = this.size.h;
    const hr = clamp(Math.min(W, H) * 0.014, 6, 13);
    const sw = Math.max(1.2, hr * 0.22);

    if (this.editing) {
      const bg = document.createElementNS(SVGNS, 'rect');
      bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%');
      bg.setAttribute('fill', 'transparent');
      bg.dataset.role = 'bg';
      svg.appendChild(bg);
    }

    this.project.surfaces.forEach((s, i) => {
      const sel = s.id === this.selected;
      const pts = this.cornersOf(s).map(([x, y]) => [x * W, y * H]);
      const poly = document.createElementNS(SVGNS, 'polygon');
      poly.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
      const hue = (i * 67 + 190) % 360;
      poly.setAttribute('fill', sel ? `hsla(${hue},100%,60%,0.10)` : 'rgba(255,255,255,0.001)');
      poly.setAttribute('stroke', sel ? '#ffffff' : `hsl(${hue},100%,65%)`);
      poly.setAttribute('stroke-width', sel ? sw * 1.6 : sw);
      if (!sel) poly.setAttribute('stroke-dasharray', `${sw * 4} ${sw * 3}`);
      poly.dataset.role = 'poly';
      poly.dataset.id = s.id;
      poly.style.cursor = this.editing ? (s.locked ? 'pointer' : 'move') : 'default';
      svg.appendChild(poly);

      if (this.opts.labels) {
        const cx = pts.reduce((a, p) => a + p[0], 0) / 4, cy = pts.reduce((a, p) => a + p[1], 0) / 4;
        const label = document.createElementNS(SVGNS, 'text');
        label.setAttribute('x', cx); label.setAttribute('y', cy);
        label.setAttribute('text-anchor', 'middle');
        label.setAttribute('dominant-baseline', 'middle');
        label.setAttribute('fill', '#fff');
        label.setAttribute('font-size', clamp(hr * 1.3, 10, 18));
        label.setAttribute('font-family', 'system-ui, sans-serif');
        label.setAttribute('paint-order', 'stroke');
        label.setAttribute('stroke', 'rgba(0,0,0,.8)');
        label.setAttribute('stroke-width', 3);
        label.style.pointerEvents = 'none';
        label.textContent = (s.locked ? '🔒 ' : '') + s.name + (s.visible ? '' : ' (hidden)');
        svg.appendChild(label);
      }

      if (this.editing && sel && !s.locked) {
        pts.forEach((p, ci) => {
          const g = document.createElementNS(SVGNS, 'g');
          g.dataset.role = 'handle';
          g.dataset.id = s.id;
          g.dataset.corner = ci;
          g.style.cursor = 'grab';
          const hit = document.createElementNS(SVGNS, 'circle');
          hit.setAttribute('cx', p[0]); hit.setAttribute('cy', p[1]); hit.setAttribute('r', hr * 2.2);
          hit.setAttribute('fill', 'transparent');
          const c = document.createElementNS(SVGNS, 'circle');
          c.setAttribute('cx', p[0]); c.setAttribute('cy', p[1]); c.setAttribute('r', hr);
          const active = this.selectedCorner === ci;
          c.setAttribute('fill', active ? '#ffcc00' : 'rgba(0,0,0,0.5)');
          c.setAttribute('stroke', active ? '#fff' : '#ffcc00');
          c.setAttribute('stroke-width', sw * 1.4);
          const cross = document.createElementNS(SVGNS, 'path');
          cross.setAttribute('d', `M${p[0] - hr * 1.8},${p[1]}H${p[0] + hr * 1.8}M${p[0]},${p[1] - hr * 1.8}V${p[1] + hr * 1.8}`);
          cross.setAttribute('stroke', '#fff');
          cross.setAttribute('stroke-width', Math.max(1, sw * 0.6));
          const num = document.createElementNS(SVGNS, 'text');
          num.setAttribute('x', p[0] + hr * 1.4); num.setAttribute('y', p[1] - hr * 1.4);
          num.setAttribute('fill', '#ffcc00');
          num.setAttribute('font-size', clamp(hr * 1.1, 9, 14));
          num.setAttribute('font-family', 'system-ui, sans-serif');
          num.textContent = String(ci + 1);
          g.append(hit, c, cross, num);
          svg.appendChild(g);
        });
      }
      if (s.shape === 'custom' && (sel || !this.editing)) this.drawPoints(s, pts, sel && this.editing && !s.locked, hr, sw);
    });
  }

  // Custom outline: a dotted line, plus small handles while editing.
  drawPoints(s, quadPts, editable, hr, sw) {
    const svg = this.svg;
    const m = homography(quadPts);
    if (!m) return;
    const P = this.pointsOf(s).map(([u, v]) => applyH(m, u, v));
    const outline = document.createElementNS(SVGNS, 'polygon');
    outline.setAttribute('points', P.map((p) => p.join(',')).join(' '));
    outline.setAttribute('fill', 'none');
    outline.setAttribute('stroke', '#7cf7ff');
    outline.setAttribute('stroke-width', Math.max(1, sw * 0.8));
    outline.setAttribute('stroke-dasharray', `${sw * 2} ${sw * 2}`);
    outline.style.pointerEvents = 'none';
    svg.appendChild(outline);
    if (!editable) return;
    P.forEach((a, i) => {
      const b = P[(i + 1) % P.length];
      const edge = document.createElementNS(SVGNS, 'line');
      edge.setAttribute('x1', a[0]); edge.setAttribute('y1', a[1]);
      edge.setAttribute('x2', b[0]); edge.setAttribute('y2', b[1]);
      edge.setAttribute('stroke', 'transparent');
      edge.setAttribute('stroke-width', hr * 1.6);
      edge.dataset.role = 'pedge';
      edge.dataset.id = s.id;
      edge.dataset.index = i;
      edge.style.cursor = 'copy';
      svg.appendChild(edge);
    });
    const r = hr * 0.6;
    P.forEach((p, i) => {
      const g = document.createElementNS(SVGNS, 'g');
      g.dataset.role = 'point';
      g.dataset.id = s.id;
      g.dataset.index = i;
      g.style.cursor = 'grab';
      const hit = document.createElementNS(SVGNS, 'circle');
      hit.setAttribute('cx', p[0]); hit.setAttribute('cy', p[1]); hit.setAttribute('r', r * 2.2);
      hit.setAttribute('fill', 'transparent');
      const d = document.createElementNS(SVGNS, 'rect');
      d.setAttribute('x', p[0] - r); d.setAttribute('y', p[1] - r);
      d.setAttribute('width', r * 2); d.setAttribute('height', r * 2);
      d.setAttribute('transform', `rotate(45 ${p[0]} ${p[1]})`);
      d.setAttribute('fill', this.selectedPoint === i ? '#7cf7ff' : 'rgba(0,0,0,0.6)');
      d.setAttribute('stroke', '#7cf7ff');
      d.setAttribute('stroke-width', sw);
      g.append(hit, d);
      svg.appendChild(g);
    });
  }

  // stage position (0..1) -> position inside the shape (0..1)
  toShape(s, pos) {
    const W = this.size.w, H = this.size.h;
    const m = homography(this.cornersOf(s).map(([x, y]) => [x * W, y * H]));
    const inv = m && invert3(m);
    if (!inv) return null;
    const [u, v] = applyH(inv, pos[0] * W, pos[1] * H);
    return [+clamp(u, 0, 1).toFixed(4), +clamp(v, 0, 1).toFixed(4)];
  }

  applyPoints(id, points, done) {
    const s = this.project.surfaces.find((x) => x.id === id);
    const rt = this.surfaces.get(id);
    if (!s || !rt) return;
    if (done) { s.points = points; this.pointsOverride = null; }
    else this.pointsOverride = { id, points };
    for (const l of rt.layers) this.setPoints(l, points);
    this.drawOverlay();
    if (!this.opts.onPoints) return;
    if (done) { this.opts.onPoints(id, points, true); return; }
    this.pendingPoints = { id, points };
    if (!this.pointsRaf) {
      this.pointsRaf = requestAnimationFrame(() => {
        this.pointsRaf = 0;
        const pp = this.pendingPoints;
        if (pp) this.opts.onPoints(pp.id, pp.points, false);
      });
    }
  }

  // ---------- pointer editing ----------
  bindPointer() {
    const svg = this.svg;
    const toLocal = (e) => {
      const r = this.container.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    };

    svg.addEventListener('pointerdown', (e) => {
      if (!this.editing || !this.project) return;
      const t = e.target.closest('[data-role]');
      const role = t && t.dataset.role;
      const pos = toLocal(e);
      if (role === 'point') {
        const id = t.dataset.id, index = +t.dataset.index;
        const s = this.project.surfaces.find((x) => x.id === id);
        if (!s) return;
        this.selectedPoint = index;
        this.drag = { type: 'point', id, index, orig: this.pointsOf(s).map((c) => c.slice()) };
      } else if (role === 'pedge') {
        return; // double-click adds a point
      } else if (role === 'handle') {
        const id = t.dataset.id, corner = +t.dataset.corner;
        const s = this.project.surfaces.find((x) => x.id === id);
        if (!s) return;
        this.selectedCorner = corner;
        this.drag = { type: 'corner', id, corner, start: pos, orig: s.corners.map((c) => c.slice()) };
      } else if (role === 'poly') {
        let id = t.dataset.id;
        const sel = this.currentSurface();
        if (sel && pointInPoly(pos[0], pos[1], sel.corners)) id = sel.id;
        const s = this.project.surfaces.find((x) => x.id === id);
        if (id !== this.selected) this.select(id, null);
        else { this.selectedCorner = null; this.drawOverlay(); }
        if (s && !s.locked) this.drag = { type: 'move', id, start: pos, orig: s.corners.map((c) => c.slice()) };
      } else {
        this.select(null);
        return;
      }
      if (this.drag) svg.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    svg.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const d = this.drag;
      const pos = toLocal(e);
      if (d.type === 'point') {
        const s = this.project.surfaces.find((x) => x.id === d.id);
        const q = s && this.toShape(s, pos);
        if (!q) return;
        const points = d.orig.map((c) => c.slice());
        points[d.index] = q;
        this.applyPoints(d.id, points, false);
        return;
      }
      const k = e.shiftKey ? 0.25 : 1;
      const dx = (pos[0] - d.start[0]) * k, dy = (pos[1] - d.start[1]) * k;
      let corners;
      if (d.type === 'corner') {
        corners = d.orig.map((c) => c.slice());
        let nx = d.orig[d.corner][0] + dx, ny = d.orig[d.corner][1] + dy;
        if (!e.altKey) [nx, ny] = this.snap(nx, ny, d.id);
        corners[d.corner] = [nx, ny];
      } else {
        corners = d.orig.map(([x, y]) => [x + dx, y + dy]);
      }
      this.applyCorners(d.id, corners, false);
    });

    const end = (e) => {
      if (!this.drag) return;
      const d = this.drag;
      this.drag = null;
      this.pendingCorners = null;
      this.pendingPoints = null;
      try { svg.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (d.type === 'point') {
        if (this.pointsOverride && this.pointsOverride.id === d.id) this.applyPoints(d.id, this.pointsOverride.points, true);
        return;
      }
      if (this.override && this.override.id === d.id) {
        const corners = this.override.corners;
        if (this.opts.onCorners) this.opts.onCorners(d.id, corners, true);
        const s = this.project.surfaces.find((x) => x.id === d.id);
        if (s) s.corners = corners;
        this.override = null;
      }
    };
    svg.addEventListener('pointerup', end);
    // double-click a line to add a point there, double-click a point to remove it
    svg.addEventListener('dblclick', (e) => {
      if (!this.editing || !this.project) return;
      const t = e.target.closest('[data-role]');
      if (!t || (t.dataset.role !== 'point' && t.dataset.role !== 'pedge')) return;
      const s = this.project.surfaces.find((x) => x.id === t.dataset.id);
      if (!s || s.locked) return;
      const points = this.pointsOf(s).map((c) => c.slice());
      const i = +t.dataset.index;
      if (t.dataset.role === 'point') {
        if (points.length <= 3) return;
        points.splice(i, 1);
      } else {
        if (points.length >= MAX_PTS) return;
        const q = this.toShape(s, toLocal(e));
        if (!q) return;
        points.splice(i + 1, 0, q);
      }
      this.selectedPoint = null;
      this.applyPoints(s.id, points, true);
      e.preventDefault();
    });
    svg.addEventListener('pointercancel', end);
  }

  snap(x, y, id) {
    const W = this.size.w, H = this.size.h;
    const R = 10;
    let best = null, bd = R;
    for (const s of this.project.surfaces) {
      if (s.id === id || !s.visible) continue;
      for (const c of s.corners) {
        const d = Math.hypot((c[0] - x) * W, (c[1] - y) * H);
        if (d < bd) { bd = d; best = c; }
      }
    }
    if (best) return [best[0], best[1]];
    if (Math.abs(x * W) < R) x = 0; else if (Math.abs((1 - x) * W) < R) x = 1;
    if (Math.abs(y * H) < R) y = 0; else if (Math.abs((1 - y) * H) < R) y = 1;
    return [x, y];
  }

  applyCorners(id, corners, done) {
    corners = corners.map(([x, y]) => [clamp(x, -0.5, 1.5), clamp(y, -0.5, 1.5)]);
    const rt = this.surfaces.get(id);
    if (!rt) return;
    if (done) {
      const s = this.project.surfaces.find((x) => x.id === id);
      if (s) s.corners = corners;
      this.override = null;
    } else {
      this.override = { id, corners };
    }
    this.layout(rt);
    this.drawOverlay();
    if (this.opts.onCorners) {
      if (done) this.opts.onCorners(id, corners, true);
      else {
        this.pendingCorners = { id, corners };
        if (!this.cornerRaf) {
          this.cornerRaf = requestAnimationFrame(() => {
            this.cornerRaf = 0;
            const pc = this.pendingCorners;
            if (pc) this.opts.onCorners(pc.id, pc.corners, false);
          });
        }
      }
    }
  }
}

// ---------------------------------------------------------------- thumbnails
// One small shared WebGL renderer draws GPU effect previews, then each
// preview copies the result into its own 2D canvas.
let thumbGL = null;
let thumbFailed = false;
function thumbRenderer(w, h) {
  if (!thumbGL) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.setClearColor(0x000000, 1);
    thumbGL = {
      renderer,
      camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
      shared: { uView: { value: new THREE.Vector2(w, h) }, uLevel: { value: 0 }, uBeat: { value: 0 }, uBands: { value: new Array(16).fill(0) } },
      uH: { value: new THREE.Matrix3().set(w, 0, 0, 0, h, 0, 0, 0, 1) },
      w: 0, h: 0,
    };
  }
  if (thumbGL.w !== w || thumbGL.h !== h) {
    thumbGL.renderer.setSize(w, h, false);
    thumbGL.shared.uView.value.set(w, h);
    thumbGL.uH.value.set(w, 0, 0, 0, h, 0, 0, 0, 1);
    thumbGL.w = w; thumbGL.h = h;
  }
  return thumbGL;
}

class Thumb {
  constructor(canvas, effect, params) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    // effect can be an id, or an effect object (the shader editor previews unsaved code)
    this.effect = effect;
    this.fx = resolveFx(effect);
    this.setParams(params);
    this.state = {};
    this.time = Math.random() * 10;
  }
  draw(dt, audio) {
    const { ctx, canvas, fx } = this;
    this.time += dt;
    if (fx.gpu) {
      if (thumbFailed) return;
      let T;
      try { T = thumbRenderer(canvas.width, canvas.height); } catch (e) { thumbFailed = true; return; }
      if (!this.mesh) {
        this.material = makeMaterial(fx, Object.assign({ uH: T.uH }, T.shared));
        blendFor(this.material, 'normal');
        setParamUniforms(this.material, fx, this.params);
        this.material.uniforms.uRes.value.set(canvas.width, canvas.height);
        this.mesh = new THREE.Mesh(QUAD, this.material);
        this.mesh.frustumCulled = false;
        this.scene = new THREE.Scene();
        this.scene.add(this.mesh);
      }
      if (audio) {
        T.shared.uLevel.value = audio.level;
        T.shared.uBeat.value = audio.beat;
      }
      this.material.uniforms.uTime.value = this.time;
      T.renderer.render(this.scene, T.camera);
      ctx.drawImage(T.renderer.domElement, 0, 0);
      return;
    }
    ctx.save();
    if (!fx.persistent) ctx.clearRect(0, 0, canvas.width, canvas.height);
    try {
      fx.draw(ctx, canvas.width, canvas.height, this.time, this.params, { dt, audio, state: this.state, surface: { name: 'Preview' }, index: 0 });
    } catch (e) { /* ignore */ }
    ctx.restore();
  }
  setParams(params) {
    const out = {};
    for (const p of this.fx.params) out[p.key] = p.default;
    Object.assign(out, params || {});
    this.params = out;
    if (this.material) setParamUniforms(this.material, this.fx, this.params);
  }
  dispose() { if (this.material) this.material.dispose(); }
}

window.SLEngine = { Engine, Thumb, homography, pointInPoly, checkShader, resolveFx, THREE };
window.dispatchEvent(new Event('slengine-ready'));
