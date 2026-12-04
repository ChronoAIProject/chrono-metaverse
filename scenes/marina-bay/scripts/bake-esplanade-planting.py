"""Vary flowering cover across the Esplanade Bridge's planted spans."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import struct
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

FLOWERS = 'Esplanade flowering bougainvillea'


def planting_image(source):
    # Preserve the photographed surface detail of the existing planted strip.
    # The magenta bracts occupy contiguous patches among darker leaf clusters.
    tile = np.asarray(source.convert('RGB').resize((256,128), Image.Resampling.LANCZOS),dtype='f4')/255
    rgb = np.tile(tile,(3,8,1))
    h,w = rgb.shape[:2]
    rng = np.random.default_rng(277418)
    frequencies = ((h/2,w/10),(h/8,w/35),(h/25,w/108))
    field = np.zeros((h,w),dtype='f4')
    for (sy,sx),weight in zip(frequencies,(.55,.32,.13)):
        a = gaussian_filter(rng.standard_normal((h,w)).astype('f4'),(sy,sx),mode='wrap')
        field += weight*(a-a.mean())/max(a.std(),1e-5)
    # Keep distinct sprays of flowers and mix back to foliage at their edges.
    amount = np.clip((field-.02)/.42,0,1)
    amount = amount**2*(3-2*amount)
    r,g,b = rgb.transpose(2,0,1)
    bracts = np.clip((r-g+.35*(b-g)-.012)/.12,0,1)
    mask = bracts*(1-amount)
    # Colour the nonflowering shoots with the leaf chromaticity from this same
    # planting image, retaining the measured luminance variation of each cluster.
    leaf = tile[(tile[:,:,1]>tile[:,:,0]*1.08)&(tile[:,:,1]>tile[:,:,2]*1.20)]
    if len(leaf)<30:
        raise ValueError('Source has insufficient leaf pixels')
    channel_ratio = np.median(leaf/np.maximum(leaf[:,1:2],.02),axis=0)
    green = np.quantile(leaf[:,1],.78)
    detail = rgb @ np.array([.2126,.7152,.0722],dtype='f4')
    leaves = green * np.clip((detail/.38)**.82,.3,1.8)[:,:,None] * channel_ratio
    result = np.clip(rgb*(1-mask[:,:,None])+leaves*mask[:,:,None],0,1)
    out=io.BytesIO()
    Image.fromarray(np.rint(result*255).astype('u1')).save(out,'JPEG',quality=89,subsampling=0)
    return out.getvalue()


def bake(raw):
    n=struct.unpack_from('<I',raw,12)[0]
    doc=json.loads(raw[20:20+n])
    binary=bytearray(raw[28+n:])
    mat=next(i for i,m in enumerate(doc['materials']) if m.get('name')==FLOWERS)
    tex=doc['materials'][mat]['pbrMetallicRoughness']['baseColorTexture']['index']
    source=doc['textures'][tex]['source']
    image=doc['images'][source]
    view=doc['bufferViews'][image['bufferView']]
    offset=view.get('byteOffset',0)
    with Image.open(io.BytesIO(binary[offset:offset+view['byteLength']])) as original:
        atlas=planting_image(original)
    def accessor(index,width,dtype):
        a=doc['accessors'][index]
        v=doc['bufferViews'][a['bufferView']]
        size=np.dtype(dtype).itemsize
        return np.ndarray((a['count'],width),dtype,binary,v.get('byteOffset',0)+a.get('byteOffset',0),
                          (v.get('byteStride',size*width),size))
    rng=np.random.default_rng(912345)
    for mesh in doc['meshes']:
        for part in mesh['primitives']:
            if part.get('material')!=mat:continue
            index=part['attributes']['TEXCOORD_0']
            if doc['accessors'][index]['componentType']!=5126:
                raise ValueError('Bridge planting expects float UVs')
            uv=accessor(index,2,'<f4')
            itype={5123:'<u2',5125:'<u4'}[doc['accessors'][part['indices']]['componentType']]
            faces=accessor(part['indices'],1,itype).reshape(-1,3)
            x=faces.ravel();y=np.roll(faces,1,axis=1).ravel()
            count,group=connected_components(coo_matrix((np.ones(len(x)),(x,y)),shape=(len(uv),len(uv))),directed=False)
            for k in range(count):
                keep=group==k
                # Integer shifts register the original tile at a different part
                # of the long atlas on each disconnected planting trough.
                uv[keep]=(uv[keep]+[rng.integers(8),rng.integers(3)])/np.array([8,3])
    # Repack the original views so the source flower sheet isn't shipped twice.
    chunks=[]
    for i,v in enumerate(doc['bufferViews']):
        start=v.get('byteOffset',0)
        chunks.append(atlas if i==image['bufferView'] else binary[start:start+v['byteLength']])
    packed=bytearray()
    for v,data in zip(doc['bufferViews'],chunks,strict=True):
        packed.extend(bytes(-len(packed)%4));v['byteOffset']=len(packed);v['byteLength']=len(data);packed.extend(data)
    packed.extend(bytes(-len(packed)%4))
    doc['buffers'][0]['byteLength']=len(packed);image['mimeType']='image/jpeg'
    header=json.dumps(doc,ensure_ascii=False,separators=(',',':')).encode()
    header+=b' '*(-len(header)%4)
    return struct.pack('<4sIII4s',b'glTF',2,28+len(header)+len(packed),len(header),b'JSON')+header+struct.pack('<I4s',len(packed),b'BIN\0')+packed


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('source',type=Path);cli.add_argument('output',type=Path)
    args=cli.parse_args();result=bake(args.source.read_bytes());args.output.write_bytes(result)
    print(hashlib.sha256(result).hexdigest())
