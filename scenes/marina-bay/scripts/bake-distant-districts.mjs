/** Build a compact MVT skyline from the pinned, height-bearing urban source level. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = createRequire(new URL('../../../web/package.json', import.meta.url));
const { VectorTile, classifyRings } = await import(web.resolve('@mapbox/vector-tile'));
const { default: Pbf } = await import(web.resolve('pbf'));
const reference = fileURLToPath(new URL('../references/distant-districts/', import.meta.url));
const source = JSON.parse(await readFile(join(reference, 'source.json')));
const output = resolve(process.argv[2] ?? reference);
const python = process.argv[3] ?? 'python3';
const simplify = fileURLToPath(new URL('./simplify-distant-districts.py', import.meta.url));
const fields = ['render_height', 'render_min_height', 'colour'];

async function childFeatures(x, y, quadrant) {
  const url = source.source.replace('{z}', source.detailZoom).replace('{x}', x).replace('{y}', y);
  let bytes;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (response.ok) { bytes = new Uint8Array(await response.arrayBuffer()); break; }
    await response.body?.cancel();
    if (response.status < 500 || attempt === 2) throw Error('MVT '+response.status+' '+url);
  }
  const layer = new VectorTile(new Pbf(bytes)).layers.building;
  const rows = [];
  const left = 2048 * (quadrant % 2), top = 2048 * Math.floor(quadrant / 2);
  for (let index = 0; index < (layer?.length ?? 0); index++) {
    const feature = layer.feature(index), props = feature.properties;
    const height = props.render_height;
    if (feature.type !== 3 || props.hide_3d || !Number.isFinite(height) ||
        height < source.minimumHeightMetres || height > 1000) continue;
    const attributes = { render_height: height };
    if (props.render_min_height > 0 && props.render_min_height < height) attributes.render_min_height = props.render_min_height;
    if (typeof props.colour === 'string') attributes.colour = props.colour;
    for (const polygon of classifyRings(feature.loadGeometry())) {
      rows.push({
        attributes, bounds: [left,top,left+2048,top+2048],
        rings: polygon.map(r => r.map(p => [left + p.x * 2048 / feature.extent, top + p.y * 2048 / feature.extent])),
      });
    }
  }
  return rows;
}

function encode(features) {
  const values = [], valueIndices = new Map(), writer = new Pbf();
  function tags(attributes) {
    const result = [];
    for (const [index, field] of fields.entries()) {
      const value = attributes[field];
      if (value === undefined) continue;
      if (!valueIndices.has(value)) { valueIndices.set(value,values.length); values.push(value); }
      result.push(index, valueIndices.get(value));
    }
    return result;
  }
  const zigzag = number => number < 0 ? -2 * number - 1 : 2 * number;
  writer.writeMessage(3, (_, layer) => {
    layer.writeVarintField(15, 2); layer.writeStringField(1, 'building'); layer.writeVarintField(5, 4096);
    for (const feature of features) {
      layer.writeMessage(2, (feature, encoded) => {
        encoded.writeVarintField(3, 3);
        encoded.writePackedVarint(2, tags(feature.attributes));
        const commands = []; let x = 0, y = 0;
        for (const ring of feature.rings) {
          commands.push(9);
          for (const [k,[px,py]] of ring.entries()) {
            if (k === 1) commands.push((ring.length - 1) * 8 + 2);
            commands.push(zigzag(px - x), zigzag(py - y)); x = px; y = py;
          }
          commands.push(15);
        }
        encoded.writePackedVarint(4, commands);
      }, feature);
    }
    for (const key of fields) layer.writeStringField(3, key);
    for (const value of values) layer.writeMessage(4, (v,w) =>
      typeof v === 'string' ? w.writeStringField(1,v) : w.writeDoubleField(3,v), value);
  });
  return writer.finish();
}

async function parent(x,y) {
  const input = [];
  for (let k=0;k<4;k++) input.push(...await childFeatures(x*2+k%2,y*2+Math.floor(k/2),k));
  const polygons = input.length ? JSON.parse(execFileSync(python,[simplify],{
    input:JSON.stringify({features:input,tolerance:source.simplifyTileUnits}),encoding:'utf8',maxBuffer:48*1024*1024,
  })) : [];
  // Tallest silhouettes have priority within the decoder's per-tile vertex budget.
  polygons.sort((a,b)=>b.attributes.render_height-a.attributes.render_height);
  const features=[];let vertices=0;
  for(const poly of polygons){
    const count=poly.rings.reduce((n,r)=>n+r.length+1,0);
    if(vertices+count>46500)continue;
    features.push(poly);vertices+=count;
  }
  const bytes=encode(features), file=join(String(source.displayZoom),String(x),y+'.pbf');
  await mkdir(join(output,String(source.displayZoom),String(x)),{recursive:true});
  await writeFile(join(output,file),bytes);
  return {file,features:features.length,vertices,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}

const queue=[],tiles=[];
for(let x=source.columns[0];x<=source.columns[1];x++)for(let y=source.rows[0];y<=source.rows[1];y++)queue.push([x,y]);
await Promise.all(Array.from({length:4},async()=>{let coords;while((coords=queue.pop()))tiles.push(await parent(...coords));}));
tiles.sort((a,b)=>a.file.localeCompare(b.file,'en'));
await writeFile(join(output,'inventory.json'),JSON.stringify(tiles,null,2)+'\n');
console.log(tiles.length,'tiles,',tiles.reduce((n,t)=>n+t.features,0),'building polygons,',tiles.reduce((n,t)=>n+t.bytes,0),'bytes');
