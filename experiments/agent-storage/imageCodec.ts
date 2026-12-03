/** Preview-only Agent image decoder/re-encoder. Never stores the original bytes. */
import { PhotonImage } from '@cf-wasm/photon';
import { imageSize } from 'image-size';
import { orientation as readOrientation } from 'exifr';
import webpFactory from '@jsquash/webp/codec/enc/webp_enc.js';
import { defaultOptions } from '@jsquash/webp/meta.js';
import webpWasm from '@jsquash/webp/codec/enc/webp_enc.wasm';

export type AgentImageReason = 'format' | 'bytes' | 'dimensions' | 'container' | 'decode' | 'encode_size' | 'encoder';
export class AgentImageInvalid extends Error { constructor(readonly reason: AgentImageReason = 'format') { super('Invalid image'); } }
const fail = (reason: AgentImageReason = 'format'): never => { throw new AgentImageInvalid(reason); };
const MAX_BYTES=1_000_000, MAX_EDGE=4096, MAX_PIXELS=4_000_000;
let encoder: ReturnType<typeof webpFactory> | undefined;
function getEncoder() {
  if (!encoder) {
    const pending=webpFactory({ noInitialRun:true, instantiateWasm(imports:WebAssembly.Imports,callback:(instance:WebAssembly.Instance)=>void) { const instance=new WebAssembly.Instance(webpWasm,imports);callback(instance);return instance.exports; } });
    encoder=pending;
    void pending.catch(() => { if (encoder === pending) encoder=undefined; });
  }
  return encoder;
}
function name(bytes:Uint8Array, at:number, length:number):string { return String.fromCharCode(...bytes.subarray(at,at+length)); }
/** Reject animation, truncated chunks and trailing RIFF/PNG content before decode. */
function checkContainer(bytes:Uint8Array, type:string):Uint8Array | null {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (type==='png') {
    let pos=8, end=false;
    while(pos+12<=bytes.length) {
      const length=view.getUint32(pos,false), tag=name(bytes,pos+4,4);
      if(length>bytes.length-pos-12 || tag==='acTL' || tag==='fcTL' || tag==='fdAT') fail('container');
      pos+=12+length;
      if(tag==='IEND') { if(length!==0 || pos!==bytes.length) fail('container');end=true;break; }
    }
    if(!end) fail('container');
    return null;
  }
  if(type==='webp') {
    if(bytes.length<12 || name(bytes,0,4)!=='RIFF' || name(bytes,8,4)!=='WEBP' || view.getUint32(4,true)!==bytes.length-8) fail('container');
    let pos=12, exif:Uint8Array | null=null;
    while(pos<bytes.length) {
      if(pos+8>bytes.length) fail('container');
      const tag=name(bytes,pos,4), length=view.getUint32(pos+4,true), start=pos+8, next=start+length+(length&1);
      if(next>bytes.length || tag==='ANIM' || tag==='ANMF' || (tag==='VP8X' && (length<10 || (bytes[start]&2)!==0))) fail('container');
      if(tag==='EXIF') {const chunk=bytes.subarray(start,start+length);exif=chunk.subarray(name(chunk,0,6)==='Exif\0\0'?6:0);}
      pos=next;
    }
    return exif;
  }
  if(type==='jpg') return null;
  return fail('container'); // GIF, animated formats and unknown types are unsupported.
}

/**
 * Fully decodes a bounded PNG/JPEG/static WebP and outputs metadata-free WebP.
 * CPU/memory isolation, native decoder correctness and production limits still
 * need independent verification; this is not malware scanning.
 */
export async function normalizeAgentPreviewImage(dataUrl:string):Promise<string> {
  const match=/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if(!match) return fail('format');
  if(match[2].length>Math.ceil(MAX_BYTES/3)*4) return fail('bytes');
  let binary:string;
  try {binary=atob(match![2]);} catch {return fail('format');}
  if(!binary.length || binary.length>MAX_BYTES || btoa(binary)!==match![2]) fail('bytes');
  const input=Uint8Array.from(binary,c=>c.charCodeAt(0));
  let info:ReturnType<typeof imageSize>;
  try {info=imageSize(input);} catch {return fail('dimensions');}
  // File extensions and browser-supplied MIME types are not authoritative.
  // Detect the actual container from bounded bytes, then validate and fully
  // decode it before emitting a new metadata-free WebP.
  const type=info.type;
  if(!type || !['png', 'jpg', 'webp'].includes(type)) fail('format');
  if(!info.width || !info.height || info.width>MAX_EDGE || info.height>MAX_EDGE || info.width*info.height>MAX_PIXELS) fail('dimensions');
  const exif=checkContainer(input,type!);
  let orientation=1;
  try {orientation=Number(await readOrientation(exif||input))||1;} catch { /* no usable metadata */ }
  if(!Number.isInteger(orientation) || orientation<1 || orientation>8) orientation=1;
  let decoded:PhotonImage | undefined;
  let phase: AgentImageReason = 'decode';
  try {
    decoded=PhotonImage.new_from_byteslice(input);
    const width=decoded.get_width(),height=decoded.get_height();
    if(width!==info.width || height!==info.height) fail('decode');
    const raw=decoded.get_raw_pixels();if(raw.length!==width*height*4) fail('decode');
    const outWidth=orientation>=5?height:width, outHeight=orientation>=5?width:height;
    const pixels=new Uint8Array(raw.length);
    for(let y=0;y<outHeight;y++) for(let x=0;x<outWidth;x++) {
      let sx=x,sy=y;
      switch(orientation) {
        case 2:sx=width-1-x;break;case 3:sx=width-1-x;sy=height-1-y;break;case 4:sy=height-1-y;break;
        case 5:sx=y;sy=x;break;case 6:sx=y;sy=height-1-x;break;case 7:sx=width-1-y;sy=height-1-x;break;case 8:sx=width-1-y;sy=x;break;
      }
      const from=(sy*width+sx)*4,to=(y*outWidth+x)*4;
      pixels[to]=raw[from];pixels[to+1]=raw[from+1];pixels[to+2]=raw[from+2];pixels[to+3]=raw[from+3];
    }
    // A valid input under 1 MB can expand beyond the storage/provider limit
    // when encoded at a fixed quality. Retry with bounded lower qualities,
    // preserving dimensions, before rejecting it. Never bypass decoding.
    phase = 'encoder';
    const codec=await getEncoder();
    let result: Uint8Array | undefined;
    for (const quality of [82, 68, 52, 36, 20]) {
      result=codec.encode(pixels,outWidth,outHeight,{...defaultOptions,quality});
      if(result && result.length && result.length<=MAX_BYTES) break;
    }
    if(!result || !result.length || result.length>MAX_BYTES) return fail('encode_size');
    let output='';for(let i=0;i<result.length;i+=8192) output+=String.fromCharCode(...result.subarray(i,i+8192));
    return `data:image/webp;base64,${btoa(output)}`;
  } catch (error) { if (error instanceof AgentImageInvalid) throw error; return fail(phase); } finally {decoded?.free();}
}
