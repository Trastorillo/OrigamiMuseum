# Origami Museum

Web app para ver las figuras de origami de [sketchfab.com/trastorillo](https://sketchfab.com/trastorillo) en 3D, en **realidad mixta con las Meta Quest 3** (passthrough) y en **realidad aumentada en el móvil** (Chrome de Android), con los vídeos de los pasos de YouTube al lado.

Es una web estática (HTML + three.js r160 + WebXR), sin compilar nada. Se publica tal cual en GitHub Pages.

## Cómo funciona

- **Galería**: la app lee en vivo la lista de modelos de tu perfil de Sketchfab, así que cada figura nueva que subas aparece sola. Además añade lo que pongas en `modelos.json`.
- **Ficha de cada figura**: visor 3D, vídeo de YouTube y lista de pasos. Al tocar un paso, el vídeo salta a ese paso.
- **Realidad mixta**: botón «Ver en realidad mixta». Solo se activa si la figura tiene su archivo `.glb` en la carpeta `modelos/` (Sketchfab no deja cargar sus modelos dentro de otra app sin descargarlos).

## Añadir una figura o sus vídeos

Todo se hace en `modelos.json`. Ejemplo completo:

```json
{
  "usuarioSketchfab": "trastorillo",
  "leerSketchfab": true,
  "modelos": [
    {
      "id": "grulla",
      "nombre": "Grulla",
      "sketchfab": "UID-DEL-MODELO",
      "glb": "modelos/grulla.glb",
      "escala": 1,
      "video": "https://youtu.be/ID_DEL_VIDEO",
      "pasos": [
        { "titulo": "Base preliminar", "inicio": "0:00" },
        { "titulo": "Base de pájaro",  "inicio": "1:45" },
        { "titulo": "Cuello y cola",   "video": "https://youtu.be/OTRO_VIDEO" },
        { "titulo": "Figura terminada", "glb": "modelos/grulla-paso4.glb" }
      ]
    }
  ]
}
```

| Campo | Qué es |
|---|---|
| `autor` | Diseñador de la figura (sale en la galería). |
| `archivoSketchfab` | Nombre del archivo tal como lo descarga Sketchfab (sin `.glb`). Sirve para emparejar la figura con su modelo de Sketchfab sin tener que buscar el UID. |
| `miniatura` | Imagen de la galería. Si la figura se empareja con Sketchfab, se usa la de Sketchfab. |
| `sketchfab` | El UID del modelo: lo último de su dirección (`sketchfab.com/3d-models/nombre-`**`abc123...`**). Así se usa su miniatura y su visor. |
| `glb` | Archivo 3D para la realidad mixta (dentro de `modelos/`). |
| `escala` | 1 = la figura mide 25 cm por su lado mayor. 0.6 = 15 cm, etc. |
| `video` | Vídeo general de la figura (o una lista de reproducción). |
| `pasos[].inicio` | Minuto del paso dentro del vídeo general (`"1:45"` o segundos). |
| `pasos[].video` | Vídeo propio de ese paso (si grabas un vídeo por paso). |
| `pasos[].glb` | Opcional: un modelo distinto para ese paso (si modelas la figura a medio plegar). |

Vale cualquier enlace de YouTube: `youtu.be/…`, `youtube.com/watch?v=…`, `shorts/…`, con o sin `?t=90`.

Un paso sin vídeo aparece como «vídeo pronto», así que puedes escribir todos los pasos ya y añadir los vídeos según los subas.

## Conseguir el `.glb` de una figura

En la página del modelo en Sketchfab: **Download 3D model → glTF (o GLB)**. Si baja un `.zip` con `scene.gltf`, `scene.bin` y `textures/`, pon esa carpeta en `modelos/grulla/` y usa `"glb": "modelos/grulla/scene.gltf"`. También vale exportar desde Blender como `.glb`.

### Optimizar modelos de fotogrametría

La fotogrametría suele dar cientos de miles o millones de triángulos y texturas de 4K u 8K: demasiado para el navegador de las Quest. `herramientas/optimizar.mjs` lo arregla en un paso:

```bash
npm i @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer sharp
node herramientas/optimizar.mjs original.glb modelos/grulla.glb 100000 2048
```

Reduce la malla a unos 100.000 triángulos, pasa las texturas a WebP de 2048 px y comprime la geometría con meshopt. En una prueba, 1 millón de triángulos y 24 MB quedaron en 100.000 triángulos y 0,8 MB. Para una figura que se ve sola en la mesa, entre 50.000 y 150.000 triángulos va fluido en las Quest 3; con varias figuras a la vez, baja a 30.000–50.000 cada una.

## Menú y varias figuras en realidad mixta

Dentro de la realidad mixta hay un **menú flotante con todas las figuras** (con miniatura, ocho por página). Se abre con **B / Y**, o apuntando al cartel de la figura y disparando; en el móvil, con el botón ☰. Elige una figura, apunta a la mesa y colócala. Puedes tener **hasta 6 figuras a la vez** (unos 600.000 triángulos en total, que las Quest 3 mueven con soltura). Al pasar de 6 se quita la más antigua, y las figuras quitadas se descargan de la memoria. Apuntar a una figura y disparar la selecciona, y el joystick, el agarre y A/X actúan sobre la seleccionada. Cambia `MAX_FIGURAS` en `js/xr.js` si quieres otro límite.

## Controles en realidad mixta

| Meta Quest 3 | Móvil | Acción |
|---|---|---|
| Gatillo o pellizco apuntando a mesa/suelo | Tocar la pantalla | Colocar la figura elegida |
| B / Y | Botón ☰ | Abrir o cerrar el menú de figuras |
| Gatillo sobre una figura | Botón 🗑 (quitar la seleccionada) | Seleccionarla |
| Botón de agarre (y mover el mando) | — | Mover y girar la figura en la mano |
| Agarre con los dos mandos | Botones − / + | Cambiar el tamaño |
| Joystick izquierda/derecha | Botón ⟳ | Girar |
| Joystick arriba/abajo | Botones − / + | Tamaño |
| A / X | › | Paso siguiente de la seleccionada |


Al salir de la realidad mixta, el vídeo queda en el paso en el que estabas.

## Probar en local

```bash
python -m http.server 8080
```

Abre http://localhost:8080. Las Quest necesitan HTTPS para la realidad mixta, así que para probar en el visor lo más cómodo es GitHub Pages (o el `servidor_https.py` de Carioca de Luz).

## Publicar en GitHub Pages

En el repositorio: **Settings → Pages → Source: Deploy from a branch → `main` / root**. La web queda en `https://trastorillo.github.io/<repositorio>/`.

## Archivos

- `index.html`, `estilos.css`: la página.
- `js/app.js`: galería, fichas, YouTube.
- `js/visor.js`: carga de modelos y visor 3D.
- `js/xr.js`: realidad mixta / aumentada (WebXR).
- `modelos.json`: tus figuras, pasos y vídeos.
- `modelos/`: archivos `.glb` ya optimizados (unos 100.000 triángulos y 1 MB cada uno).
- `miniaturas/`: imágenes de la galería.
- `herramientas/optimizar.mjs`: optimizador de modelos.

Limitaciones: en iPhone/iPad Safari no hay WebXR, así que allí solo funciona el visor 3D y los vídeos. Los vídeos de YouTube no se pueden reproducir dentro de la realidad mixta; se ven en la página antes o después.

## Apoyar el proyecto

Si te ha gustado y te apetece, puedes invitarme a un café ☕. Sin compromiso, ¡gracias!

[![Invítame a un café en Ko-fi](https://img.shields.io/badge/Ko--fi-Inv%C3%ADtame_a_un_caf%C3%A9-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/trastorillo)
