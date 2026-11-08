// Optimiza modelos de fotogrametría para que carguen bien en las Meta Quest 3.
// Uso: node herramientas/optimizar.mjs entrada.glb salida.glb [triangulos=100000] [textura=2048]
// Hace: limpia y suelda vértices, reduce polígonos hasta ~N triángulos, redimensiona texturas a WebP
// y comprime la geometría con meshopt (la app ya sabe leerlo).
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, simplify, textureCompress, meshopt, flatten, join } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const [entrada, salida, trisArg = '100000', texArg = '2048'] = process.argv.slice(2);
if (!entrada || !salida) { console.log('Uso: node optimizar.mjs entrada.glb salida.glb [triangulos] [textura]'); process.exit(1); }
const objetivo = parseInt(trisArg, 10), tex = parseInt(texArg, 10);

await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(entrada);

const triangulos = () => doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives())
  .reduce((n, p) => n + ((p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3), 0);

const antes = triangulos();
await doc.transform(dedup(), flatten(), join(), weld());
for (let i = 0, ratio = Math.min(1, objetivo / Math.max(1, triangulos())); i < 4 && triangulos() > objetivo * 1.1; i++) {
  await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.01 * (i + 1), lockBorder: false }));
  ratio = Math.min(1, objetivo / Math.max(1, triangulos()));
}
await doc.transform(
  textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 85, resize: [tex, tex] }),
  prune(), dedup(),
  meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
);
await io.write(salida, doc);
const fs = await import('node:fs');
console.log(`${entrada}: ${Math.round(antes).toLocaleString('es')} → ${Math.round(triangulos()).toLocaleString('es')} triángulos, `
  + `${(fs.statSync(entrada).size / 1e6).toFixed(1)} MB → ${(fs.statSync(salida).size / 1e6).toFixed(1)} MB`);
