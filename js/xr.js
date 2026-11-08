// Sesión WebXR: realidad mixta (passthrough) en Meta Quest 3 y realidad aumentada en Chrome de Android.
// Si el dispositivo solo tiene realidad virtual, se usa un fondo neutro con suelo.
import * as THREE from 'three';
import { cargarModelo, crearLuces } from './visor.js';

export async function soporteXR() {
  if (!navigator.xr || !window.isSecureContext) return null;
  try { if (await navigator.xr.isSessionSupported('immersive-ar')) return 'immersive-ar'; } catch {}
  try { if (await navigator.xr.isSessionSupported('immersive-vr')) return 'immersive-vr'; } catch {}
  return null;
}

const ZONA_MUERTA = 0.2;

export async function iniciarXR({ modo, figura, pasoInicial = 0, alCambiarPaso, alTerminar }) {
  if (!modo) throw new Error('Este navegador no tiene WebXR.');
  const capa = document.getElementById('capaAR');

  // --- Escena ---
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.xr.enabled = true;
  const escena = new THREE.Scene();
  crearLuces(escena);
  const camara = new THREE.PerspectiveCamera(70, 1, 0.01, 50);
  if (modo === 'immersive-vr') {
    escena.background = new THREE.Color(0x2a2724);
    const suelo = new THREE.GridHelper(10, 20, 0x6b645a, 0x3a362f);
    escena.add(suelo);
  }

  const raiz = new THREE.Group();   // la figura (se mueve, gira y escala)
  raiz.visible = false;
  escena.add(raiz);
  let modelo = await cargarModelo(figura.glb, figura.escala);
  raiz.add(modelo);

  // Sombra suave en el suelo, ayuda mucho a "apoyar" la figura en la mesa
  const sombra = new THREE.Mesh(
    new THREE.CircleGeometry(0.16, 40),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false }),
  );
  sombra.rotation.x = -Math.PI / 2;
  sombra.position.y = 0.001;
  raiz.add(sombra);

  // Retícula de colocación
  const reticula = new THREE.Mesh(
    new THREE.RingGeometry(0.05, 0.065, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }),
  );
  reticula.matrixAutoUpdate = false;
  reticula.visible = false;
  escena.add(reticula);

  // Panel flotante con el nombre y el paso
  const panel = crearPanel();
  escena.add(panel.malla);

  // Rayos de los mandos
  for (let i = 0; i < 2; i++) {
    const c = renderer.xr.getController(i);
    const linea = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }),
    );
    linea.scale.z = 2;
    c.addEventListener('connected', (e) => { linea.visible = e.data.targetRayMode === 'tracked-pointer'; });
    c.add(linea);
    escena.add(c);
  }

  // --- Sesión ---
  const opciones = { optionalFeatures: ['local-floor', 'hit-test', 'hand-tracking'] };
  if (modo === 'immersive-ar') {
    opciones.optionalFeatures.push('dom-overlay');
    opciones.domOverlay = { root: capa };
  }
  const sesion = await navigator.xr.requestSession(modo, opciones);
  let tipoEspacio = 'local-floor';
  try { await sesion.requestReferenceSpace('local-floor'); } catch { tipoEspacio = 'local'; }
  renderer.xr.setReferenceSpaceType(tipoEspacio);
  await renderer.xr.setSession(sesion);
  const conOverlay = !!sesion.domOverlayState;
  capa.hidden = !conOverlay;
  document.getElementById('capaTitulo').textContent = figura.nombre;

  // Fuentes de hit-test: la vista (móvil) y cada mando (Quest)
  let fuenteVista = null;
  const fuentesMando = new Map();
  sesion.requestReferenceSpace('viewer')
    .then((s) => sesion.requestHitTestSource?.({ space: s }))
    .then((f) => { fuenteVista = f || null; })
    .catch(() => {});
  const prepararFuentes = () => {
    for (const src of sesion.inputSources) {
      if (src.targetRayMode !== 'tracked-pointer' || fuentesMando.has(src) || !sesion.requestHitTestSource) continue;
      fuentesMando.set(src, null);
      sesion.requestHitTestSource({ space: src.targetRaySpace })
        .then((f) => fuentesMando.set(src, f)).catch(() => {});
    }
  };
  sesion.addEventListener('inputsourceschange', prepararFuentes);
  prepararFuentes();
  let ultimaFuente = null; // el último mando que pulsó el gatillo manda en la retícula

  // --- Estado ---
  let paso = Math.min(Math.max(0, pasoInicial), Math.max(0, figura.pasos.length - 1));
  let escala = 1;
  let colocada = false;
  const agarres = new Map(); // inputSource -> { desfase: Matrix4 }
  let dosManos = null;       // { distancia, escala }
  const botonesPrevios = new Map();
  const tmpM = new THREE.Matrix4(), tmpV = new THREE.Vector3(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3();

  const textoPaso = () => {
    const n = figura.pasos.length;
    if (!n) return '';
    const p = figura.pasos[paso];
    return `Paso ${paso + 1}/${n}: ${p.titulo || ''}`;
  };
  const ayuda = () => {
    if (conOverlay) return colocada ? 'Toca otra superficie para moverla' : 'Apunta a una mesa o al suelo y toca';
    if (!colocada) return 'Apunta a una mesa o al suelo y pulsa el gatillo (o pellizca)';
    return 'Agarre: mover · Joystick: girar y tamaño' + (figura.pasos.length > 1 ? ' · A/B (X/Y): pasos' : '');
  };
  const refrescarTextos = () => {
    panel.dibujar(figura.nombre, textoPaso(), ayuda());
    document.getElementById('capaPaso').textContent = figura.pasos.length ? `Paso ${paso + 1}/${figura.pasos.length}` : '';
    document.getElementById('capaAyuda').textContent = ayuda();
    document.getElementById('pasoAnt').hidden = document.getElementById('pasoSig').hidden = figura.pasos.length < 2;
  };

  async function cambiarPaso(delta) {
    const n = figura.pasos.length;
    if (n < 2) return;
    paso = (paso + delta + n) % n;
    refrescarTextos();
    alCambiarPaso?.(paso);
    const ruta = figura.pasos[paso].glb || figura.glb;
    const escalaPaso = figura.pasos[paso].escala || figura.escala;
    try {
      const nuevo = await cargarModelo(ruta, escalaPaso);
      raiz.remove(modelo);
      modelo = nuevo;
      raiz.add(modelo);
    } catch (e) { console.warn('No se pudo cargar el modelo del paso', e); }
  }

  function aplicarEscala(s) {
    escala = THREE.MathUtils.clamp(s, 0.2, 8);
    raiz.scale.setScalar(escala);
  }

  function mirarAlUsuario() {
    const cam = renderer.xr.getCamera();
    cam.getWorldPosition(tmpV);
    raiz.rotation.set(0, Math.atan2(tmpV.x - raiz.position.x, tmpV.z - raiz.position.z), 0);
  }

  function colocar(frame, src) {
    const ref = renderer.xr.getReferenceSpace();
    if (reticula.visible) {
      raiz.position.setFromMatrixPosition(reticula.matrix);
    } else if (src && frame) {
      // Sin hit-test: 60 cm por delante del mando, o de la vista
      const pose = frame.getPose(src.targetRaySpace, ref);
      if (pose) {
        tmpM.fromArray(pose.transform.matrix);
        tmpV.set(0, 0, -0.6).applyMatrix4(tmpM);
        raiz.position.copy(tmpV);
      }
    } else {
      const cam = renderer.xr.getCamera();
      cam.getWorldPosition(tmpV);
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(tmpQ));
      dir.y = 0; dir.normalize();
      raiz.position.copy(tmpV).addScaledVector(dir, 0.6);
      raiz.position.y -= 0.35;
    }
    mirarAlUsuario();
    raiz.visible = true;
    colocada = true;
    refrescarTextos();
  }

  // --- Eventos de entrada ---
  let frameActual = null;
  sesion.addEventListener('select', (e) => {
    if (agarres.size) return;
    if (e.inputSource.targetRayMode === 'tracked-pointer') ultimaFuente = e.inputSource;
    colocar(e.frame || frameActual, e.inputSource.targetRayMode === 'screen' ? null : e.inputSource);
  });
  sesion.addEventListener('squeezestart', (e) => {
    if (!colocada || !e.inputSource.gripSpace) return;
    const pose = e.frame.getPose(e.inputSource.gripSpace, renderer.xr.getReferenceSpace());
    if (!pose) return;
    raiz.updateMatrix();
    const desfase = tmpM.fromArray(pose.transform.matrix).clone().invert().multiply(raiz.matrix);
    agarres.set(e.inputSource, { desfase });
    dosManos = null;
  });
  sesion.addEventListener('squeezeend', (e) => { agarres.delete(e.inputSource); dosManos = null; });

  // Botones de la capa del móvil (no deben contar como "colocar")
  const botones = {
    pasoAnt: () => cambiarPaso(-1), pasoSig: () => cambiarPaso(1),
    menos: () => aplicarEscala(escala / 1.25), mas: () => aplicarEscala(escala * 1.25),
    girar: () => { raiz.rotation.y += Math.PI / 4; }, salirAR: () => sesion.end(),
  };
  const limpiadores = [];
  for (const [id, fn] of Object.entries(botones)) {
    const el = document.getElementById(id);
    const clic = (ev) => { ev.stopPropagation(); fn(); };
    const antes = (ev) => ev.preventDefault();
    el.addEventListener('click', clic);
    el.addEventListener('beforexrselect', antes);
    limpiadores.push(() => { el.removeEventListener('click', clic); el.removeEventListener('beforexrselect', antes); });
  }

  // --- Bucle ---
  let ultimo = performance.now();
  renderer.setAnimationLoop((t, frame) => {
    const dt = Math.min(0.1, (t - ultimo) / 1000); ultimo = t;
    frameActual = frame;
    if (!frame) { renderer.render(escena, camara); return; }
    const ref = renderer.xr.getReferenceSpace();

    // Retícula
    let fuente = (ultimaFuente && fuentesMando.get(ultimaFuente)) || null;
    if (!fuente) for (const f of fuentesMando.values()) { if (f) { fuente = f; break; } }
    if (!fuente) fuente = fuenteVista;
    reticula.visible = false;
    if (fuente && !agarres.size) {
      const res = frame.getHitTestResults(fuente);
      if (res.length) {
        const pose = res[0].getPose(ref);
        if (pose) { reticula.visible = true; reticula.matrix.fromArray(pose.transform.matrix); }
      }
    }

    // Agarrar con uno o dos mandos
    const lista = [...agarres.entries()];
    if (lista.length === 1) {
      const [src, { desfase }] = lista[0];
      const pose = src.gripSpace && frame.getPose(src.gripSpace, ref);
      if (pose) {
        tmpM.fromArray(pose.transform.matrix).multiply(desfase);
        tmpM.decompose(tmpV, tmpQ, tmpS);
        raiz.position.copy(tmpV);
        raiz.quaternion.copy(tmpQ);
      }
    } else if (lista.length >= 2) {
      const p = lista.slice(0, 2).map(([src]) => src.gripSpace && frame.getPose(src.gripSpace, ref));
      if (p[0] && p[1]) {
        const a = new THREE.Vector3().setFromMatrixPosition(tmpM.fromArray(p[0].transform.matrix));
        const b = new THREE.Vector3().setFromMatrixPosition(tmpM.fromArray(p[1].transform.matrix));
        const d = a.distanceTo(b);
        if (!dosManos) dosManos = { distancia: d, escala };
        else aplicarEscala(dosManos.escala * d / Math.max(0.01, dosManos.distancia));
      }
    }

    // Joysticks y botones A/B/X/Y
    for (const src of sesion.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      const x = gp.axes[2] ?? 0, y = gp.axes[3] ?? 0;
      if (colocada && Math.abs(x) > ZONA_MUERTA) raiz.rotateY(-x * 2 * dt);
      if (colocada && Math.abs(y) > ZONA_MUERTA) aplicarEscala(escala * (1 - y * 1.2 * dt));
      const prev = botonesPrevios.get(src) || [];
      const ahora = gp.buttons.map((b) => b.pressed);
      if (ahora[4] && !prev[4]) cambiarPaso(1);   // A / X
      if (ahora[5] && !prev[5]) cambiarPaso(-1);  // B / Y
      botonesPrevios.set(src, ahora);
    }

    // Panel: encima de la figura (o delante de la vista) y mirando al usuario
    const cam = renderer.xr.getCamera();
    cam.getWorldPosition(tmpV);
    if (colocada) {
      const alto = (modelo.userData.altura || 0.2) * escala;
      panel.malla.position.copy(raiz.position).add(new THREE.Vector3(0, alto + 0.09, 0));
    } else {
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(tmpQ));
      panel.malla.position.copy(tmpV).addScaledVector(dir, 0.9);
      panel.malla.position.y -= 0.1;
    }
    panel.malla.lookAt(tmpV.x, panel.malla.position.y, tmpV.z);
    panel.malla.visible = !conOverlay;

    renderer.render(escena, camara);
  });

  refrescarTextos();
  window.__origamiXR = { raiz, sesion, estado: () => ({ colocada, paso, escala }) }; // para depurar

  sesion.addEventListener('end', () => {
    renderer.setAnimationLoop(null);
    limpiadores.forEach((f) => f());
    for (const f of fuentesMando.values()) f?.cancel();
    fuenteVista?.cancel();
    capa.hidden = true;
    panel.textura.dispose();
    renderer.dispose();
    alTerminar?.();
  });
}

// Panel de texto dibujado en un canvas
function crearPanel() {
  const lienzo = document.createElement('canvas');
  lienzo.width = 1024; lienzo.height = 300;
  const ctx = lienzo.getContext('2d');
  const textura = new THREE.CanvasTexture(lienzo);
  textura.colorSpace = THREE.SRGBColorSpace;
  const malla = new THREE.Mesh(
    new THREE.PlaneGeometry(0.34, 0.34 * 300 / 1024),
    new THREE.MeshBasicMaterial({ map: textura, transparent: true, depthWrite: false }),
  );
  malla.renderOrder = 10;

  function recortar(texto, ancho) {
    if (ctx.measureText(texto).width <= ancho) return texto;
    while (texto.length > 1 && ctx.measureText(texto + '…').width > ancho) texto = texto.slice(0, -1);
    return texto + '…';
  }

  function dibujar(titulo, paso, ayuda) {
    ctx.clearRect(0, 0, 1024, 300);
    ctx.fillStyle = 'rgba(28,26,23,0.82)';
    ctx.beginPath(); ctx.roundRect(8, 8, 1008, 284, 40); ctx.fill();
    ctx.fillStyle = '#e2625a';
    ctx.fillRect(40, 48, 10, 64);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 64px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(recortar(titulo, 920), 72, 82);
    ctx.font = '44px system-ui, sans-serif';
    ctx.fillStyle = '#f1ece2';
    if (paso) ctx.fillText(recortar(paso, 940), 44, 168);
    ctx.font = '32px system-ui, sans-serif';
    ctx.fillStyle = '#b9b1a4';
    ctx.fillText(recortar(ayuda, 940), 44, paso ? 240 : 180);
    textura.needsUpdate = true;
  }
  return { malla, textura, dibujar };
}
