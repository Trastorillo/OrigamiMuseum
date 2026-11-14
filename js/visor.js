// Carga de modelos (GLB/glTF) y visor 3D en la página.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const TAMANO_BASE = 0.25; // metros: lado mayor de la figura con escala 1 (tamaño real de un origami grande)
const cargador = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder); // modelos optimizados con herramientas/optimizar.mjs
const cache = new Map();

// Devuelve un Group con la figura centrada, apoyada en y=0 y con el lado mayor = TAMANO_BASE * escala.
export async function cargarModelo(ruta, escala = 1) {
  let original;
  if (ruta === 'demo') {
    original = crearPajarita();
  } else {
    if (!cache.has(ruta)) cache.set(ruta, cargador.loadAsync(ruta).then((g) => g.scene));
    try { original = (await cache.get(ruta)).clone(true); }
    catch (e) { cache.delete(ruta); throw e; }
  }
  original.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => { if (m) m.side = THREE.DoubleSide; }); // el papel se ve por las dos caras
    }
  });
  const caja = new THREE.Box3().setFromObject(original);
  const tam = caja.getSize(new THREE.Vector3());
  const centro = caja.getCenter(new THREE.Vector3());
  const mayor = Math.max(tam.x, tam.y, tam.z) || 1;
  const s = (TAMANO_BASE * escala) / mayor;
  original.scale.multiplyScalar(s);
  original.position.set(-centro.x * s, -caja.min.y * s, -centro.z * s);
  const grupo = new THREE.Group();
  grupo.add(original);
  grupo.userData.altura = tam.y * s;
  return grupo;
}

// Libera de la memoria (GPU y RAM) los modelos cacheados que ya no se usan. Se llama al quitar figuras
// en realidad mixta, para que seis figuras a la vez no acumulen las que se quitaron.
export async function liberarModelos(rutasEnUso) {
  for (const [ruta, promesa] of [...cache]) {
    if (rutasEnUso.has(ruta)) continue;
    cache.delete(ruta);
    try {
      (await promesa).traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m) continue;
          for (const k of Object.keys(m)) if (m[k] && m[k].isTexture) m[k].dispose();
          m.dispose();
        }
      });
    } catch { /* ya estaba fallido */ }
  }
}

export function crearLuces(escena) {
  escena.add(new THREE.HemisphereLight(0xffffff, 0x8a7f70, 1.6));
  const sol = new THREE.DirectionalLight(0xffffff, 1.8);
  sol.position.set(0.6, 1.5, 0.8);
  escena.add(sol);
}

// Pajarita de papel muy simplificada, para probar sin descargar nada.
function crearPajarita() {
  const v = (x, y, z) => [x, y, z];
  const tri = [];
  const add = (a, b, c) => tri.push(...a, ...b, ...c);
  const lomoA = v(-0.045, 0.07, 0), lomoB = v(0.045, 0.07, 0);
  for (const z of [1, -1]) {
    const quilla = v(0, 0.0, 0.018 * z);
    add(lomoA, lomoB, quilla);                                   // cuerpo
    add(v(-0.035, 0.07, 0), v(0.035, 0.07, 0), v(0.0, 0.085, 0.14 * z)); // ala
    add(v(0.03, 0.06, 0), v(0.012, 0.035, 0.006 * z), v(0.115, 0.15, 0));  // cuello
    add(v(0.115, 0.15, 0), v(0.105, 0.145, 0.004 * z), v(0.14, 0.125, 0)); // cabeza
    add(v(-0.03, 0.06, 0), v(-0.012, 0.035, 0.006 * z), v(-0.12, 0.14, 0)); // cola
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tri, 3));
  g.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({ color: 0xc8443c, roughness: 0.85, flatShading: true, side: THREE.DoubleSide });
  const malla = new THREE.Mesh(g, m);
  const grupo = new THREE.Group();
  grupo.add(malla);
  return grupo;
}

// Visor con ratón/dedo dentro de la ficha.
export class Visor3D {
  constructor(contenedor) {
    this.contenedor = contenedor;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    contenedor.appendChild(this.renderer.domElement);
    const pista = document.createElement('span');
    pista.className = 'pista';
    pista.textContent = 'Arrastra para girar · rueda o pellizca para acercar';
    contenedor.appendChild(pista);

    this.escena = new THREE.Scene();
    crearLuces(this.escena);
    this.camara = new THREE.PerspectiveCamera(35, 1, 0.01, 20);
    this.camara.position.set(0.35, 0.3, 0.55);
    this.controles = new OrbitControls(this.camara, this.renderer.domElement);
    this.controles.enableDamping = true;
    this.controles.autoRotate = true;
    this.controles.autoRotateSpeed = 1.2;
    this.controles.minDistance = 0.1;
    this.controles.maxDistance = 3;
    this.controles.addEventListener('start', () => { this.controles.autoRotate = false; });
    this.modelo = null;
    this.peticion = 0;

    this.ro = new ResizeObserver(() => this.ajustar());
    this.ro.observe(contenedor);
    this.ajustar();
    this.renderer.setAnimationLoop(() => {
      this.controles.update();
      this.renderer.render(this.escena, this.camara);
    });
  }

  ajustar() {
    const w = this.contenedor.clientWidth || 1, h = this.contenedor.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camara.aspect = w / h;
    this.camara.updateProjectionMatrix();
  }

  async cargar(ruta, escala = 1) {
    const n = ++this.peticion;
    const m = await cargarModelo(ruta, escala);
    if (n !== this.peticion || !this.renderer) return;
    if (this.modelo) this.escena.remove(this.modelo);
    this.modelo = m;
    this.escena.add(m);
    const h = m.userData.altura || 0.2;
    this.controles.target.set(0, h / 2, 0);
    this.camara.position.set(0.35 * escala, h / 2 + 0.22 * escala, 0.55 * escala);
  }

  destruir() {
    this.renderer.setAnimationLoop(null);
    this.ro.disconnect();
    this.controles.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.renderer = null;
  }
}
