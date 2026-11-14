// Origami XR: galería, ficha de cada figura, vídeos de YouTube y arranque de la realidad mixta.
import { Visor3D } from './visor.js';
import { soporteXR, iniciarXR } from './xr.js';

const $ = (id) => document.getElementById(id);
const ICONO = '<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M6 40 32 8l8 22 18-6-20 32z" fill="currentColor"/></svg>';

let figuras = [];          // lista combinada (modelos.json + Sketchfab)
let visor = null;          // visor 3D de la ficha
let figuraActual = null;
let pasoActual = -1;
let modoXR = null;         // 'immersive-ar' | 'immersive-vr' | null

// ---------- Datos ----------

async function cargarConfig() {
  const r = await fetch('modelos.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('No se pudo leer modelos.json');
  return r.json();
}

async function leerSketchfab(usuario) {
  const lista = [];
  let url = `https://api.sketchfab.com/v3/models?user=${encodeURIComponent(usuario)}&count=24&sort_by=-publishedAt`;
  for (let i = 0; url && i < 10; i++) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Sketchfab respondió ' + r.status);
    const d = await r.json();
    lista.push(...d.results);
    url = d.next;
  }
  return lista;
}

function miniaturaDe(m) {
  const imgs = (m.thumbnails && m.thumbnails.images) || [];
  const buena = imgs.filter((i) => i.width >= 400).sort((a, b) => a.width - b.width)[0] || imgs[0];
  return buena ? buena.url : '';
}

// "Origami Fox. Roman Diaz" y "origami_fox._roman_diaz" (nombre del archivo descargado) dan lo mismo.
const normalizar = (t) => (t || '').normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g, '');

function combinar(config, sketchfab) {
  const porUid = new Map(sketchfab.map((m) => [m.uid, m]));
  const porNombre = new Map(sketchfab.map((m) => [normalizar(m.name), m]));
  const usados = new Set();
  const salida = [];
  for (const c of config.modelos || []) {
    const s = (c.sketchfab && porUid.get(c.sketchfab))
      || (c.archivoSketchfab && porNombre.get(normalizar(c.archivoSketchfab))) || null;
    if (s) usados.add(s.uid);
    salida.push({
      id: c.id || c.sketchfab,
      nombre: c.nombre || (s && s.name) || 'Sin nombre',
      autor: c.autor || '',
      descripcion: c.descripcion ?? (s ? limpiarTexto(s.description) : ''),
      sketchfab: c.sketchfab || (s && s.uid) || '',
      miniatura: (s && miniaturaDe(s)) || c.miniatura || '',
      glb: c.glb || '',
      escala: c.escala || 1,
      video: c.video || '',
      pasos: c.pasos || [],
    });
  }
  for (const s of sketchfab) {
    if (usados.has(s.uid)) continue;
    salida.push({
      id: s.uid, nombre: s.name, autor: '', descripcion: limpiarTexto(s.description), sketchfab: s.uid,
      miniatura: miniaturaDe(s), glb: '', escala: 1, video: '', pasos: [],
    });
  }
  return salida;
}

function limpiarTexto(t) {
  return (t || '').replace(/<[^>]*>/g, '').trim().slice(0, 400);
}

// ---------- YouTube ----------

// Acepta youtu.be/ID, youtube.com/watch?v=ID, /shorts/ID, /embed/ID, ?list=... y tiempos t=90, t=1m30s, "1:30".
export function analizarYouTube(url) {
  if (!url) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  let id = '';
  if (u.hostname.includes('youtu.be')) id = u.pathname.slice(1);
  else if (u.pathname.startsWith('/watch')) id = u.searchParams.get('v') || '';
  else {
    const m = u.pathname.match(/\/(shorts|embed|live)\/([^/?#]+)/);
    if (m) id = m[2];
  }
  const lista = u.searchParams.get('list') || '';
  const inicio = segundos(u.searchParams.get('t') || u.searchParams.get('start') || '');
  if (!id && !lista) return null;
  return { id, lista, inicio };
}

export function segundos(t) {
  if (t === undefined || t === null || t === '') return 0;
  if (typeof t === 'number') return Math.max(0, Math.floor(t));
  const s = String(t).trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s.includes(':')) return s.split(':').reduce((acc, p) => acc * 60 + (parseInt(p, 10) || 0), 0);
  const m = s.match(/(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

function urlEmbed(yt, inicioExtra) {
  const inicio = inicioExtra || yt.inicio || 0;
  const p = new URLSearchParams({ rel: '0', modestbranding: '1', playsinline: '1' });
  if (inicio) p.set('start', String(inicio));
  if (yt.id) {
    if (yt.lista) p.set('list', yt.lista);
    return `https://www.youtube-nocookie.com/embed/${yt.id}?${p}`;
  }
  p.set('list', yt.lista);
  return `https://www.youtube-nocookie.com/embed/videoseries?${p}`;
}

// Vídeo de un paso: su propio enlace, o el vídeo general de la figura empezando en "inicio".
function videoDePaso(fig, paso) {
  if (paso && paso.video) return analizarYouTube(paso.video);
  const general = analizarYouTube(fig.video);
  if (!general) return null;
  if (paso && paso.inicio !== undefined) return { ...general, inicio: segundos(paso.inicio) };
  return general;
}

function mostrarVideo(fig, indice) {
  const caja = $('video');
  const paso = indice >= 0 ? fig.pasos[indice] : null;
  const yt = videoDePaso(fig, paso);
  if (!yt) {
    caja.textContent = paso ? 'Este paso aún no tiene vídeo.' : 'Aún no hay vídeo para esta figura.';
    return;
  }
  caja.innerHTML = '';
  const f = document.createElement('iframe');
  f.src = urlEmbed(yt);
  f.title = paso ? `Paso ${indice + 1}: ${paso.titulo || ''}` : fig.nombre;
  f.allow = 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share';
  f.allowFullscreen = true;
  f.loading = 'lazy';
  caja.appendChild(f);
}

// ---------- Vistas ----------

function pintarGaleria() {
  const g = $('galeria');
  g.innerHTML = '';
  for (const f of figuras) {
    const b = document.createElement('button');
    b.className = 'tarjeta';
    b.addEventListener('click', () => { location.hash = '#/figura/' + encodeURIComponent(f.id); });
    const mini = f.miniatura
      ? `<img class="miniatura" src="${escapar(f.miniatura)}" alt="" loading="lazy">`
      : `<div class="miniatura vacia">${ICONO}</div>`;
    const nVideos = f.pasos.filter((p) => p.video || (f.video && p.inicio !== undefined)).length + (f.video ? 1 : 0);
    b.innerHTML = `${mini}<div class="info"><h3>${escapar(f.nombre)}</h3>${f.autor ? `<p class="autor">Diseño: ${escapar(f.autor)}</p>` : ''}<div class="etiquetas">
      <span class="etiqueta ${f.glb ? 'si' : ''}">${f.glb ? 'Realidad mixta' : 'Solo 3D'}</span>
      ${f.pasos.length ? `<span class="etiqueta">${f.pasos.length} pasos</span>` : ''}
      <span class="etiqueta ${nVideos ? 'si' : ''}">${nVideos ? 'Con vídeo' : 'Vídeo pronto'}</span>
    </div></div>`;
    g.appendChild(b);
  }
}

function abrirFigura(id) {
  const f = figuras.find((x) => x.id === id);
  if (!f) { location.hash = ''; return; }
  figuraActual = f;
  pasoActual = -1;
  $('vistaGaleria').hidden = true;
  $('vistaDetalle').hidden = false;
  $('titulo').textContent = f.nombre;
  $('descripcion').textContent = [f.autor ? 'Diseño: ' + f.autor + '.' : '', f.descripcion || ''].filter(Boolean).join(' ');
  document.title = f.nombre + ' · Origami XR';

  const sk = $('enlaceSketchfab');
  sk.hidden = !f.sketchfab;
  if (f.sketchfab) sk.href = `https://sketchfab.com/3d-models/${f.sketchfab}`;

  // Visor: three.js si hay GLB, si no el visor de Sketchfab.
  const caja = $('visor');
  if (visor) { visor.destruir(); visor = null; }
  caja.innerHTML = '';
  if (f.glb) {
    visor = new Visor3D(caja);
    visor.cargar(f.glb, f.escala).catch((e) => { caja.innerHTML = `<p class="pista">No se pudo cargar el modelo: ${escapar(e.message)}</p>`; });
  } else if (f.sketchfab) {
    const fr = document.createElement('iframe');
    fr.src = `https://sketchfab.com/models/${f.sketchfab}/embed?autostart=1&preload=1&ui_infos=0&ui_watermark_link=0`;
    fr.title = f.nombre;
    fr.allow = 'autoplay; fullscreen; xr-spatial-tracking';
    fr.setAttribute('xr-spatial-tracking', '');
    fr.allowFullscreen = true;
    caja.appendChild(fr);
  }

  // Botón de realidad mixta
  const b = $('botonAR');
  const aviso = $('avisoAR');
  b.textContent = modoXR === 'immersive-vr' ? 'Ver en realidad virtual' : 'Ver en realidad mixta';
  if (!f.glb) {
    b.disabled = true;
    aviso.textContent = 'Para verla en realidad mixta hace falta el archivo .glb de esta figura (ver README).';
  } else if (!modoXR) {
    b.disabled = true;
    aviso.textContent = window.isSecureContext
      ? 'Abre esta página en el navegador de las Meta Quest 3 o en Chrome de Android para verla en tu habitación.'
      : 'La realidad mixta necesita HTTPS.';
  } else {
    b.disabled = false;
    aviso.textContent = '';
  }

  // Pasos
  const ol = $('pasos');
  ol.innerHTML = '';
  f.pasos.forEach((p, i) => {
    const li = document.createElement('li');
    const tieneVideo = !!videoDePaso(f, p) && (p.video || p.inicio !== undefined);
    li.innerHTML = `<button><span class="num">${i + 1}</span><span>${escapar(p.titulo || 'Paso ' + (i + 1))}</span>${tieneVideo ? '' : '<span class="sin-video">vídeo pronto</span>'}</button>`;
    li.querySelector('button').addEventListener('click', () => elegirPaso(i));
    ol.appendChild(li);
  });
  $('sinPasos').hidden = f.pasos.length > 0 || !!f.video;
  mostrarVideo(f, -1);
  window.scrollTo(0, 0);
}

function elegirPaso(i, desdeXR = false) {
  const f = figuraActual;
  if (!f) return;
  pasoActual = i;
  [...$('pasos').children].forEach((li, j) => li.classList.toggle('activo', j === i));
  if (!desdeXR) mostrarVideo(f, i);
  const paso = f.pasos[i];
  if (visor && paso && paso.glb) visor.cargar(paso.glb, paso.escala || f.escala);
}

function irAGaleria() {
  if (visor) { visor.destruir(); visor = null; }
  figuraActual = null;
  $('vistaDetalle').hidden = true;
  $('vistaGaleria').hidden = false;
  document.title = 'Origami en realidad mixta';
}

function rutear() {
  const m = location.hash.match(/^#\/figura\/(.+)$/);
  if (m) abrirFigura(decodeURIComponent(m[1]));
  else irAGaleria();
}

function escapar(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Arranque ----------

async function iniciar() {
  $('volver').addEventListener('click', () => { location.hash = ''; });
  window.addEventListener('hashchange', rutear);

  modoXR = await soporteXR();
  $('estadoXR').textContent = modoXR === 'immersive-ar' ? 'Realidad mixta disponible'
    : modoXR === 'immersive-vr' ? 'Realidad virtual disponible' : '';

  $('botonAR').addEventListener('click', () => {
    const f = figuraActual;
    if (!f || !f.glb) return;
    iniciarXR({
      modo: modoXR,
      figuras,
      figura: f,
      pasoInicial: Math.max(0, pasoActual),
      alCambiarPaso: (i) => elegirPaso(i, true),
      alTerminar: (paso) => { if (paso !== undefined) pasoActual = paso; if (pasoActual >= 0) mostrarVideo(f, pasoActual); },
    }).catch((e) => { $('avisoAR').textContent = 'No se pudo iniciar: ' + e.message; });
  });

  let config = { modelos: [] };
  try { config = await cargarConfig(); } catch (e) { $('avisoGaleria').hidden = false; $('avisoGaleria').textContent = e.message; }

  let sk = [];
  if (config.leerSketchfab !== false && config.usuarioSketchfab) {
    try { sk = await leerSketchfab(config.usuarioSketchfab); }
    catch (e) {
      $('avisoGaleria').hidden = false;
      $('avisoGaleria').textContent = 'No se pudo leer la lista de Sketchfab ahora mismo; se muestran solo las figuras de modelos.json.';
    }
  }
  figuras = combinar(config, sk);
  pintarGaleria();
  rutear();
}

iniciar();
