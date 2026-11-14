// Sesión WebXR: realidad mixta (passthrough) en Meta Quest 3 y realidad aumentada en Chrome de Android.
// Dentro de la sesión hay un menú con todas las figuras y se pueden colocar varias a la vez.
// Si el dispositivo solo tiene realidad virtual, se usa un fondo neutro con suelo.
import * as THREE from 'three';
import { cargarModelo, crearLuces, liberarModelos } from './visor.js';

export async function soporteXR() {
  if (!navigator.xr || !window.isSecureContext) return null;
  try { if (await navigator.xr.isSessionSupported('immersive-ar')) return 'immersive-ar'; } catch {}
  try { if (await navigator.xr.isSessionSupported('immersive-vr')) return 'immersive-vr'; } catch {}
  return null;
}

// Cada figura son ~100.000 triángulos y una textura de 2048 px (unos 25 MB de memoria gráfica).
// Seis a la vez son ~600.000 triángulos, que es lo que las Quest 3 mueven con soltura.
export const MAX_FIGURAS = 6;
const ZONA_MUERTA = 0.2;
const POR_PAGINA = 8;

export async function iniciarXR({ modo, figuras = [], figura = null, pasoInicial = 0, alCambiarPaso, alTerminar }) {
  if (!modo) throw new Error('Este navegador no tiene WebXR.');
  const capa = document.getElementById('capaAR');
  const disponibles = figuras.filter((f) => f.glb);

  // --- Sesión (lo primero, para no perder el gesto del usuario mientras cargan los modelos) ---
  const opciones = { optionalFeatures: ['local-floor', 'hit-test', 'hand-tracking'] };
  if (modo === 'immersive-ar') {
    opciones.optionalFeatures.push('dom-overlay');
    opciones.domOverlay = { root: capa };
  }
  const sesion = await navigator.xr.requestSession(modo, opciones);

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
    escena.add(new THREE.GridHelper(10, 20, 0x6b645a, 0x3a362f));
  }

  // Sombra suave bajo cada figura, ayuda a "apoyarla" en la mesa
  const geoSombra = new THREE.CircleGeometry(0.16, 40);
  const matSombra = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false });
  // Aro que marca la figura seleccionada
  const aro = new THREE.Mesh(
    new THREE.RingGeometry(0.175, 0.185, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xe2625a, transparent: true, opacity: 0.9, depthWrite: false }),
  );
  aro.position.y = 0.002;

  // Retícula de colocación
  const reticula = new THREE.Mesh(
    new THREE.RingGeometry(0.05, 0.065, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }),
  );
  reticula.matrixAutoUpdate = false;
  reticula.visible = false;
  escena.add(reticula);

  const panel = crearPanel();   // nombre, paso y ayuda
  escena.add(panel.malla);
  const menu = crearMenu();     // rejilla con todas las figuras
  menu.malla.visible = false;
  escena.add(menu.malla);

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

  let tipoEspacio = 'local-floor';
  try { await sesion.requestReferenceSpace('local-floor'); } catch { tipoEspacio = 'local'; }
  renderer.xr.setReferenceSpaceType(tipoEspacio);
  await renderer.xr.setSession(sesion);
  const conOverlay = !!sesion.domOverlayState;
  capa.hidden = !conOverlay;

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
  const piezas = [];          // figuras colocadas: { figura, raiz, modelo, escala, paso }
  let activa = null;          // la pieza seleccionada
  let pendiente = figura;     // figura elegida, esperando a que se coloque
  let cargando = false;
  let aviso = '';
  let pagina = 0;
  let zonaEncima = null;
  let menuAbierto = false;
  const agarres = new Map();  // inputSource -> { pieza, desfase }
  let dosManos = null;        // { distancia, escala }
  const botonesPrevios = new Map();
  const ejePrevio = new Map();
  const tmpM = new THREE.Matrix4(), tmpV = new THREE.Vector3(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3();
  const caja = new THREE.Box3();
  const el = (id) => document.getElementById(id);

  // --- Textos ---
  const textoPaso = () => {
    if (!activa || pendiente || cargando) return '';
    const n = activa.figura.pasos.length;
    if (!n) return activa.figura.autor ? 'Diseño: ' + activa.figura.autor : '';
    return `Paso ${activa.paso + 1}/${n}: ${activa.figura.pasos[activa.paso].titulo || ''}`;
  };
  const ayuda = () => {
    if (aviso) return aviso;
    if (conOverlay) {
      if (pendiente) return 'Apunta a una mesa o al suelo y toca';
      return activa ? 'Toca una figura para elegirla · ☰ para añadir más' : 'Pulsa ☰ para elegir una figura';
    }
    if (pendiente) return 'Apunta a una mesa o al suelo y pulsa el gatillo (o pellizca)';
    if (!activa) return 'Pulsa B / Y, o apunta aquí y dispara, para abrir el menú';
    return 'B/Y o este cartel: menú · Agarre: mover · Joystick: girar y tamaño';
  };
  const titulo = () => (cargando ? 'Cargando…' : pendiente ? 'Coloca: ' + pendiente.nombre
    : activa ? activa.figura.nombre : 'Origami Museum');

  function refrescar() {
    panel.dibujar(titulo(), textoPaso(), ayuda());
    if (menuAbierto && !conOverlay) dibujarMenu();
    el('capaTitulo').textContent = titulo();
    el('capaAyuda').textContent = ayuda();
    const n = activa ? activa.figura.pasos.length : 0;
    el('capaPaso').textContent = n ? `Paso ${activa.paso + 1}/${n}` : `${piezas.length}/${MAX_FIGURAS}`;
    el('pasoAnt').hidden = el('pasoSig').hidden = n < 2;
    el('quitar').hidden = el('menos').hidden = el('mas').hidden = el('girar').hidden = !activa;
    if (activa) activa.raiz.add(aro); else aro.removeFromParent();
    aro.visible = piezas.length > 1;
  }

  // --- Piezas ---
  const rutaDe = (fig, paso) => (fig.pasos[paso] && fig.pasos[paso].glb) || fig.glb;
  const enUso = () => {
    const s = new Set(piezas.map((p) => rutaDe(p.figura, p.paso)));
    if (pendiente) s.add(pendiente.glb);
    return s;
  };

  function quitar(p) {
    const i = piezas.indexOf(p);
    if (i < 0) return;
    piezas.splice(i, 1);
    escena.remove(p.raiz);
    for (const [src, a] of agarres) if (a.pieza === p) agarres.delete(src);
    if (activa === p) activa = piezas[piezas.length - 1] || null;
    liberarModelos(enUso()); // descarga de la memoria los modelos que ya no se ven
    refrescar();
  }
  function quitarTodas() {
    while (piezas.length) quitar(piezas[0]);
  }

  function mirarAlUsuario(obj) {
    renderer.xr.getCamera().getWorldPosition(tmpV);
    obj.rotation.set(0, Math.atan2(tmpV.x - obj.position.x, tmpV.z - obj.position.z), 0);
  }

  async function colocarPendiente(pos) {
    const fig = pendiente;
    const paso = fig === figura ? Math.min(Math.max(0, pasoInicial), Math.max(0, fig.pasos.length - 1)) : 0;
    pendiente = null; cargando = true; aviso = '';
    refrescar();
    try {
      const modelo = await cargarModelo(rutaDe(fig, paso), (fig.pasos[paso] && fig.pasos[paso].escala) || fig.escala);
      const raiz = new THREE.Group();
      const sombra = new THREE.Mesh(geoSombra, matSombra);
      sombra.rotation.x = -Math.PI / 2;
      sombra.position.y = 0.001;
      raiz.add(modelo, sombra);
      raiz.position.copy(pos);
      mirarAlUsuario(raiz);
      escena.add(raiz);
      const p = { figura: fig, raiz, modelo, escala: 1, paso };
      piezas.push(p);
      activa = p;
      if (piezas.length > MAX_FIGURAS) {
        quitar(piezas[0]);
        aviso = `Máximo ${MAX_FIGURAS} figuras a la vez: he quitado la más antigua`;
      }
    } catch (e) {
      console.warn(e);
      aviso = 'No se pudo cargar ' + fig.nombre;
    }
    cargando = false;
    refrescar();
  }

  function elegir(fig) {
    pendiente = fig;
    aviso = '';
    cerrarMenu();
    cargarModelo(fig.glb, fig.escala).catch(() => {}); // va descargando mientras apuntas
    refrescar();
  }

  async function cambiarPaso(delta) {
    const p = activa;
    if (!p || p.figura.pasos.length < 2) return;
    const n = p.figura.pasos.length;
    p.paso = (p.paso + delta + n) % n;
    refrescar();
    if (p.figura === figura) alCambiarPaso?.(p.paso);
    try {
      const nuevo = await cargarModelo(rutaDe(p.figura, p.paso), p.figura.pasos[p.paso].escala || p.figura.escala);
      p.raiz.remove(p.modelo);
      p.modelo = nuevo;
      p.raiz.add(nuevo);
    } catch (e) { console.warn('No se pudo cargar el modelo del paso', e); }
  }

  function aplicarEscala(p, s) {
    p.escala = THREE.MathUtils.clamp(s, 0.2, 8);
    p.raiz.scale.setScalar(p.escala);
  }

  // --- Rayos ---
  function rayoDe(frame, src) {
    const pose = frame && frame.getPose(src.targetRaySpace, renderer.xr.getReferenceSpace());
    if (!pose) return null;
    tmpM.fromArray(pose.transform.matrix);
    const origen = new THREE.Vector3().setFromMatrixPosition(tmpM);
    const dir = new THREE.Vector3(0, 0, -1).transformDirection(tmpM);
    return new THREE.Ray(origen, dir);
  }
  // Punto (u, v) entre 0 y 1 donde el rayo toca un cartel plano, o null
  function tocaPlano(rayo, malla) {
    if (!malla.visible) return null;
    malla.updateMatrixWorld();
    const r = rayo.clone().applyMatrix4(tmpM.copy(malla.matrixWorld).invert());
    if (Math.abs(r.direction.z) < 1e-6) return null;
    const t = -r.origin.z / r.direction.z;
    if (t <= 0) return null;
    const u = (r.origin.x + r.direction.x * t) / malla.userData.ancho + 0.5;
    const v = 0.5 - (r.origin.y + r.direction.y * t) / malla.userData.alto;
    return (u < 0 || u > 1 || v < 0 || v > 1) ? null : { u, v };
  }
  function piezaEnRayo(rayo) {
    let mejor = null, dMejor = Infinity;
    for (const p of piezas) {
      caja.setFromObject(p.modelo);
      const pt = rayo.intersectBox(caja, tmpV);
      if (!pt) continue;
      const d = pt.distanceTo(rayo.origin);
      if (d < dMejor) { dMejor = d; mejor = p; }
    }
    return mejor;
  }
  function puntoDeColocacion(frame, src) {
    const pos = new THREE.Vector3();
    if (reticula.visible) return pos.setFromMatrixPosition(reticula.matrix);
    const rayo = src && src.targetRayMode !== 'screen' ? rayoDe(frame, src) : null;
    if (rayo) return rayo.at(0.6, pos); // sin superficie detectada: 60 cm por delante del mando
    const cam = renderer.xr.getCamera();
    cam.getWorldPosition(pos);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(tmpQ));
    dir.y = 0; dir.normalize();
    pos.addScaledVector(dir, 0.6);
    pos.y -= 0.35;
    return pos;
  }

  // --- Menú ---
  const paginas = () => Math.max(1, Math.ceil(disponibles.length / POR_PAGINA));
  function dibujarMenu() {
    const colocadas = new Set(piezas.map((p) => p.figura));
    menu.dibujar({
      figuras: disponibles.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA),
      colocadas, pendiente, pagina, paginas: paginas(),
      cuenta: `${piezas.length}/${MAX_FIGURAS} colocadas`,
      hayActiva: !!activa, hayPiezas: piezas.length > 0, encima: zonaEncima,
      alCargarImagen: () => { if (menuAbierto) dibujarMenu(); },
    });
  }
  function accionMenu(z) {
    if (z.tipo === 'figura') elegir(z.figura);
    else if (z.tipo === 'ant') { pagina = (pagina - 1 + paginas()) % paginas(); dibujarMenu(); }
    else if (z.tipo === 'sig') { pagina = (pagina + 1) % paginas(); dibujarMenu(); }
    else if (z.tipo === 'quitar') { if (activa) quitar(activa); }
    else if (z.tipo === 'quitarTodas') quitarTodas();
    else if (z.tipo === 'cerrar') cerrarMenu();
  }
  function abrirMenu() {
    menuAbierto = true;
    aviso = '';
    if (conOverlay) { el('capaMenu').hidden = false; return; }
    // Delante de la vista, a 80 cm, y se queda fijo ahí
    const cam = renderer.xr.getCamera();
    cam.getWorldPosition(tmpV);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(tmpQ));
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();
    menu.malla.position.copy(tmpV).addScaledVector(dir, 0.8);
    menu.malla.position.y -= 0.05;
    menu.malla.lookAt(tmpV.x, menu.malla.position.y, tmpV.z);
    menu.malla.visible = true;
    dibujarMenu();
  }
  function cerrarMenu() {
    menuAbierto = false;
    zonaEncima = null;
    menu.malla.visible = false;
    el('capaMenu').hidden = true;
  }
  const alternarMenu = () => { if (menuAbierto) cerrarMenu(); else abrirMenu(); refrescar(); };

  // --- Eventos de entrada ---
  sesion.addEventListener('select', (e) => {
    const src = e.inputSource;
    if (src.targetRayMode === 'tracked-pointer') ultimaFuente = src;
    const rayo = rayoDe(e.frame, src);
    if (rayo && !conOverlay) {
      if (menuAbierto) {
        const uv = tocaPlano(rayo, menu.malla);
        if (uv) { const z = menu.zonaEn(uv); if (z) accionMenu(z); return; }
      }
      if (!pendiente && tocaPlano(rayo, panel.malla)) { alternarMenu(); return; }
    }
    if (agarres.size || cargando) return;
    if (pendiente) { colocarPendiente(puntoDeColocacion(e.frame, src)); return; }
    const p = rayo && piezaEnRayo(rayo);
    if (p) { activa = p; aviso = ''; refrescar(); return; }
    if (activa && reticula.visible) { // mover la figura seleccionada a otro sitio
      activa.raiz.position.setFromMatrixPosition(reticula.matrix);
      mirarAlUsuario(activa.raiz);
    }
  });
  sesion.addEventListener('squeezestart', (e) => {
    const src = e.inputSource;
    if (!piezas.length || !src.gripSpace) return;
    const pose = e.frame.getPose(src.gripSpace, renderer.xr.getReferenceSpace());
    if (!pose) return;
    tmpM.fromArray(pose.transform.matrix);
    // Se agarra la figura a la que apuntas; si no apuntas a ninguna, la más cercana a la mano
    const otra = [...agarres.values()][0];
    const rayo = rayoDe(e.frame, src);
    let p = otra ? otra.pieza : (rayo && piezaEnRayo(rayo));
    if (!p) {
      const mano = new THREE.Vector3().setFromMatrixPosition(tmpM);
      let d = Infinity;
      for (const q of piezas) { const dq = q.raiz.position.distanceTo(mano); if (dq < d) { d = dq; p = q; } }
    }
    p.raiz.updateMatrix();
    const desfase = new THREE.Matrix4().fromArray(pose.transform.matrix).invert().multiply(p.raiz.matrix);
    agarres.set(src, { pieza: p, desfase });
    dosManos = null;
    if (activa !== p) { activa = p; refrescar(); }
  });
  sesion.addEventListener('squeezeend', (e) => { agarres.delete(e.inputSource); dosManos = null; });

  // Controles en pantalla del móvil (no deben contar como "colocar")
  const botones = {
    pasoAnt: () => cambiarPaso(-1), pasoSig: () => cambiarPaso(1),
    menos: () => activa && aplicarEscala(activa, activa.escala / 1.25),
    mas: () => activa && aplicarEscala(activa, activa.escala * 1.25),
    girar: () => { if (activa) activa.raiz.rotation.y += Math.PI / 4; },
    quitar: () => activa && quitar(activa),
    abrirMenu: () => alternarMenu(),
    salirAR: () => sesion.end(),
  };
  const limpiadores = [];
  const escuchar = (elem, tipo, fn) => { elem.addEventListener(tipo, fn); limpiadores.push(() => elem.removeEventListener(tipo, fn)); };
  for (const [id, fn] of Object.entries(botones)) {
    escuchar(el(id), 'click', (ev) => { ev.stopPropagation(); fn(); });
    escuchar(el(id), 'beforexrselect', (ev) => ev.preventDefault());
  }
  const lista = el('capaMenu');
  lista.innerHTML = '';
  for (const f of disponibles) {
    const b = document.createElement('button');
    const img = f.miniaturaLocal || f.miniatura;
    if (img) { const i = document.createElement('img'); i.src = img; i.alt = ''; i.loading = 'lazy'; b.appendChild(i); }
    const s = document.createElement('span'); s.textContent = f.nombre; b.appendChild(s);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); elegir(f); });
    lista.appendChild(b);
  }
  escuchar(lista, 'beforexrselect', (ev) => ev.preventDefault());

  // --- Bucle ---
  let ultimo = performance.now();
  renderer.setAnimationLoop((t, frame) => {
    const dt = Math.min(0.1, (t - ultimo) / 1000); ultimo = t;
    if (!frame) { renderer.render(escena, camara); return; }
    const ref = renderer.xr.getReferenceSpace();

    // ¿Algún mando apunta al menú?
    let nuevaZona = null, sobreCartel = false;
    if (!conOverlay) {
      for (const src of sesion.inputSources) {
        if (src.targetRayMode !== 'tracked-pointer') continue;
        const rayo = rayoDe(frame, src);
        if (!rayo) continue;
        const uv = menuAbierto && tocaPlano(rayo, menu.malla);
        if (uv) { sobreCartel = true; nuevaZona = menu.zonaEn(uv) || nuevaZona; }
        else if (tocaPlano(rayo, panel.malla)) sobreCartel = true;
      }
    }
    if (nuevaZona !== zonaEncima) { zonaEncima = nuevaZona; if (menuAbierto && !conOverlay) dibujarMenu(); }

    // Retícula: solo cuando hay algo que colocar o mover
    let fuente = (ultimaFuente && fuentesMando.get(ultimaFuente)) || null;
    if (!fuente) for (const f of fuentesMando.values()) { if (f) { fuente = f; break; } }
    if (!fuente) fuente = fuenteVista;
    reticula.visible = false;
    if (fuente && !agarres.size && !sobreCartel && (pendiente || activa)) {
      const res = frame.getHitTestResults(fuente);
      if (res.length) {
        const pose = res[0].getPose(ref);
        if (pose) { reticula.visible = true; reticula.matrix.fromArray(pose.transform.matrix); }
      }
    }
    reticula.material.opacity = pendiente ? 0.9 : 0.35;

    // Agarrar con uno o dos mandos
    const ag = [...agarres.entries()];
    if (ag.length === 1) {
      const [src, { pieza, desfase }] = ag[0];
      const pose = src.gripSpace && frame.getPose(src.gripSpace, ref);
      if (pose) {
        tmpM.fromArray(pose.transform.matrix).multiply(desfase);
        tmpM.decompose(tmpV, tmpQ, tmpS);
        pieza.raiz.position.copy(tmpV);
        pieza.raiz.quaternion.copy(tmpQ);
      }
    } else if (ag.length >= 2) {
      const pieza = ag[0][1].pieza;
      const p = ag.slice(0, 2).map(([src]) => src.gripSpace && frame.getPose(src.gripSpace, ref));
      if (p[0] && p[1]) {
        const a = new THREE.Vector3().setFromMatrixPosition(tmpM.fromArray(p[0].transform.matrix));
        const b = new THREE.Vector3().setFromMatrixPosition(tmpM.fromArray(p[1].transform.matrix));
        const d = a.distanceTo(b);
        if (!dosManos) dosManos = { distancia: d, escala: pieza.escala };
        else aplicarEscala(pieza, dosManos.escala * d / Math.max(0.01, dosManos.distancia));
      }
    }

    // Joysticks y botones A/B/X/Y
    for (const src of sesion.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      const x = gp.axes[2] ?? 0, y = gp.axes[3] ?? 0;
      if (menuAbierto) {
        const lado = x > 0.6 ? 1 : x < -0.6 ? -1 : 0;
        if (lado && lado !== (ejePrevio.get(src) || 0)) accionMenu({ tipo: lado > 0 ? 'sig' : 'ant' });
        ejePrevio.set(src, lado);
      } else if (activa) {
        if (Math.abs(x) > ZONA_MUERTA) activa.raiz.rotateY(-x * 2 * dt);
        if (Math.abs(y) > ZONA_MUERTA) aplicarEscala(activa, activa.escala * (1 - y * 1.2 * dt));
      }
      const prev = botonesPrevios.get(src) || [];
      const ahora = gp.buttons.map((b) => b.pressed);
      if (ahora[4] && !prev[4]) cambiarPaso(1);    // A / X
      if (ahora[5] && !prev[5]) alternarMenu();    // B / Y
      botonesPrevios.set(src, ahora);
    }

    // Cartel: encima de la figura seleccionada (o delante de la vista) y mirando al usuario
    const cam = renderer.xr.getCamera();
    cam.getWorldPosition(tmpV);
    if (activa && !pendiente) {
      const alto = (activa.modelo.userData.altura || 0.2) * activa.escala;
      panel.malla.position.copy(activa.raiz.position);
      panel.malla.position.y += alto + 0.09;
    } else if (!menuAbierto || !panel.colocado) {
      // Sigue a la vista con suavidad, un poco por debajo de los ojos
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(tmpQ));
      const destino = new THREE.Vector3().copy(tmpV).addScaledVector(dir, 0.9);
      destino.y -= 0.22;
      if (panel.colocado) panel.malla.position.lerp(destino, Math.min(1, dt * 3));
      else { panel.malla.position.copy(destino); panel.colocado = true; }
    }
    panel.malla.lookAt(tmpV.x, panel.malla.position.y, tmpV.z);
    panel.malla.visible = !conOverlay;

    renderer.render(escena, camara);
  });

  if (!pendiente) abrirMenu(); // sin figura elegida (se entró desde la galería): menú abierto de entrada
  else cargarModelo(pendiente.glb, pendiente.escala).catch(() => {});
  refrescar();
  // Para depurar desde la consola
  window.__origamiXR = {
    sesion, piezas, elegir: (id) => elegir(disponibles.find((f) => f.id === id)), alternarMenu, quitarTodas,
    estado: () => ({
      piezas: piezas.map((p) => p.figura.id), activa: activa ? activa.figura.id : null,
      pendiente: pendiente ? pendiente.id : null, menu: menuAbierto, pagina, cargando,
      escala: activa ? activa.escala : null, paso: activa ? activa.paso : null, aviso,
    }),
  };

  sesion.addEventListener('end', () => {
    renderer.setAnimationLoop(null);
    limpiadores.forEach((f) => f());
    for (const f of fuentesMando.values()) f?.cancel();
    fuenteVista?.cancel();
    capa.hidden = true;
    el('capaMenu').hidden = true;
    const ultimoPaso = piezas.find((p) => p.figura === figura)?.paso;
    piezas.length = 0;
    liberarModelos(new Set());
    panel.textura.dispose();
    menu.textura.dispose();
    renderer.dispose();
    alTerminar?.(ultimoPaso);
  });
}

function recortar(ctx, texto, ancho) {
  if (ctx.measureText(texto).width <= ancho) return texto;
  while (texto.length > 1 && ctx.measureText(texto + '…').width > ancho) texto = texto.slice(0, -1);
  return texto + '…';
}

function crearCartel(anchoPx, altoPx, anchoM) {
  const lienzo = document.createElement('canvas');
  lienzo.width = anchoPx; lienzo.height = altoPx;
  const ctx = lienzo.getContext('2d');
  const textura = new THREE.CanvasTexture(lienzo);
  textura.colorSpace = THREE.SRGBColorSpace;
  textura.anisotropy = 4;
  const altoM = anchoM * altoPx / anchoPx;
  const malla = new THREE.Mesh(
    new THREE.PlaneGeometry(anchoM, altoM),
    new THREE.MeshBasicMaterial({ map: textura, transparent: true, depthWrite: false }),
  );
  malla.userData.ancho = anchoM;
  malla.userData.alto = altoM;
  malla.renderOrder = 10;
  return { ctx, textura, malla };
}

// Cartel con el nombre, el paso y la ayuda
function crearPanel() {
  const { ctx, textura, malla } = crearCartel(1024, 300, 0.34);
  function dibujar(titulo, paso, ayuda) {
    ctx.clearRect(0, 0, 1024, 300);
    ctx.fillStyle = 'rgba(28,26,23,0.82)';
    ctx.beginPath(); ctx.roundRect(8, 8, 1008, 284, 40); ctx.fill();
    ctx.fillStyle = '#e2625a';
    ctx.fillRect(40, 48, 10, 64);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 64px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(recortar(ctx, titulo, 820), 72, 82);
    // Botón del menú
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath(); ctx.roundRect(908, 44, 76, 76, 20); ctx.fill();
    ctx.fillStyle = '#ffffff';
    for (const y of [66, 82, 98]) ctx.fillRect(928, y - 3, 36, 6);
    ctx.font = '44px system-ui, sans-serif';
    ctx.fillStyle = '#f1ece2';
    if (paso) ctx.fillText(recortar(ctx, paso, 940), 44, 168);
    ctx.font = '32px system-ui, sans-serif';
    ctx.fillStyle = '#b9b1a4';
    ctx.fillText(recortar(ctx, ayuda, 940), 44, paso ? 240 : 180);
    textura.needsUpdate = true;
  }
  return { malla, textura, dibujar, colocado: false };
}

// Menú flotante: rejilla de 4 x 2 figuras con miniatura, y botones abajo
function crearMenu() {
  const W = 1024, H = 768;
  const { ctx, textura, malla } = crearCartel(W, H, 0.8);
  const imagenes = new Map();
  let zonas = [];

  function imagenDe(fig, alCargar) {
    const url = fig.miniaturaLocal || fig.miniatura;
    if (!url) return null;
    let img = imagenes.get(url);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => alCargar?.();
      img.onerror = () => { img.rota = true; };
      img.src = url;
      imagenes.set(url, img);
    }
    return img.complete && img.naturalWidth && !img.rota ? img : null;
  }

  function boton(z, texto, activo = true) {
    const encima = activo && z.encima;
    ctx.fillStyle = encima ? '#e2625a' : 'rgba(255,255,255,0.12)';
    ctx.beginPath(); ctx.roundRect(z.x, z.y, z.w, z.h, 18); ctx.fill();
    ctx.fillStyle = activo ? '#ffffff' : 'rgba(255,255,255,0.3)';
    ctx.font = 'bold 30px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(texto, z.x + z.w / 2, z.y + z.h / 2 + 1);
    ctx.textAlign = 'left';
  }

  function dibujar(e) {
    zonas = [];
    const mismo = (a) => e.encima && e.encima.tipo === a.tipo && e.encima.figura === a.figura;
    const zona = (z) => { z.encima = mismo(z); zonas.push(z); return z; };
    ctx.clearRect(0, 0, W, H);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(28,26,23,0.9)';
    ctx.beginPath(); ctx.roundRect(4, 4, W - 8, H - 8, 36); ctx.fill();
    ctx.fillStyle = '#e2625a'; ctx.fillRect(32, 30, 8, 44);
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.fillText('Figuras', 54, 54);
    ctx.fillStyle = '#b9b1a4'; ctx.font = '28px system-ui, sans-serif';
    ctx.textAlign = 'right'; ctx.fillText(e.cuenta, W - 36, 54); ctx.textAlign = 'left';

    const cw = 235, ch = 270, x0 = 24, y0 = 92, hueco = 12;
    e.figuras.forEach((fig, i) => {
      const z = zona({ tipo: 'figura', figura: fig, x: x0 + (i % 4) * (cw + hueco), y: y0 + Math.floor(i / 4) * (ch + hueco), w: cw, h: ch });
      ctx.fillStyle = z.encima ? '#4a433b' : '#2f2b26';
      ctx.beginPath(); ctx.roundRect(z.x, z.y, cw, ch, 20); ctx.fill();
      ctx.save();
      ctx.beginPath(); ctx.roundRect(z.x + 8, z.y + 8, cw - 16, 172, 14); ctx.clip();
      ctx.fillStyle = '#ebe3d3'; ctx.fillRect(z.x + 8, z.y + 8, cw - 16, 172);
      const img = imagenDe(fig, e.alCargarImagen);
      if (img) {
        const esc = Math.max((cw - 16) / img.naturalWidth, 172 / img.naturalHeight);
        const iw = img.naturalWidth * esc, ih = img.naturalHeight * esc;
        try { ctx.drawImage(img, z.x + 8 + (cw - 16 - iw) / 2, z.y + 8 + (172 - ih) / 2, iw, ih); } catch { /* imagen no usable */ }
      }
      ctx.restore();
      if (z.encima || e.pendiente === fig) {
        ctx.strokeStyle = '#e2625a'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.roundRect(z.x + 2.5, z.y + 2.5, cw - 5, ch - 5, 18); ctx.stroke();
      }
      if (e.colocadas.has(fig)) {
        ctx.fillStyle = '#e2625a'; ctx.beginPath(); ctx.arc(z.x + cw - 30, z.y + 30, 13, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.beginPath();
        ctx.moveTo(z.x + cw - 37, z.y + 30); ctx.lineTo(z.x + cw - 32, z.y + 36); ctx.lineTo(z.x + cw - 23, z.y + 24); ctx.stroke();
      }
      ctx.fillStyle = '#ffffff'; ctx.font = 'bold 26px system-ui, sans-serif';
      ctx.fillText(recortar(ctx, fig.nombre, cw - 24), z.x + 12, z.y + 208);
      ctx.fillStyle = '#b9b1a4'; ctx.font = '21px system-ui, sans-serif';
      if (fig.autor) ctx.fillText(recortar(ctx, fig.autor, cw - 24), z.x + 12, z.y + 242);
    });

    const yb = 668, hb = 72;
    boton(zona({ tipo: 'ant', x: 24, y: yb, w: 72, h: hb }), '‹', e.paginas > 1);
    ctx.fillStyle = '#f1ece2'; ctx.font = '28px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(`${e.pagina + 1} / ${e.paginas}`, 150, yb + hb / 2); ctx.textAlign = 'left';
    boton(zona({ tipo: 'sig', x: 204, y: yb, w: 72, h: hb }), '›', e.paginas > 1);
    boton(zona({ tipo: 'quitar', x: 304, y: yb, w: 250, h: hb }), 'Quitar elegida', e.hayActiva);
    boton(zona({ tipo: 'quitarTodas', x: 566, y: yb, w: 230, h: hb }), 'Quitar todas', e.hayPiezas);
    boton(zona({ tipo: 'cerrar', x: 808, y: yb, w: 192, h: hb }), 'Cerrar');
    textura.needsUpdate = true;
  }

  // Devuelve siempre el mismo tipo de objeto para una misma zona, comparable con ===
  const memoria = new Map();
  function zonaEn({ u, v }) {
    const x = u * W, y = v * H;
    const z = zonas.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
    if (!z) return null;
    const clave = z.tipo + (z.figura ? ':' + z.figura.id : '');
    if (!memoria.has(clave)) memoria.set(clave, { tipo: z.tipo, figura: z.figura });
    return memoria.get(clave);
  }
  return { malla, textura, dibujar, zonaEn };
}
