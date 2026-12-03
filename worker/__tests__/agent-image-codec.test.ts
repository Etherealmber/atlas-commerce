import { expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { normalizeAgentPreviewImage } from '../../experiments/agent-storage/imageCodec';
import { putAgentImageDraft } from '../../experiments/agent-storage/images';

const url=(mime:string,data:Buffer)=>`data:image/${mime};base64,${data.toString('base64')}`;
it('decodes, orients and strips metadata without cropping the image',async()=>{
 const jpeg=await sharp({create:{width:8,height:4,channels:3,background:'#e42'}}).jpeg().withMetadata({orientation:6}).toBuffer();
 const value=await normalizeAgentPreviewImage(url('jpeg',jpeg));
 expect(value).toMatch(/^data:image\/webp;base64,/);
 const meta=await sharp(Buffer.from(value.split(',')[1],'base64')).metadata();
 expect(meta).toMatchObject({format:'webp',width:4,height:8});expect(meta.exif).toBeUndefined();expect(meta.icc).toBeUndefined();
 const png=await sharp({create:{width:3,height:5,channels:4,background:{r:4,g:8,b:12,alpha:0.25}}}).png().toBuffer();
 const decoded=await normalizeAgentPreviewImage(url('png',png));
 const output=sharp(Buffer.from(decoded.split(',')[1],'base64'));
 expect(await output.metadata()).toMatchObject({width:3,height:5,hasAlpha:true});
});
it('rejects animated, malformed, truncated or oversized images before creating upload intents',async()=>{
 const png=await sharp({create:{width:2,height:2,channels:3,background:'#333'}}).png().toBuffer();
 const gif=await sharp(png).gif().toBuffer();
 const webp=await sharp(png).webp().toBuffer();
 const animatedPng=Buffer.concat([png.subarray(0,png.length-12),Buffer.from([0,0,0,0,97,99,84,76,0,0,0,0]),png.subarray(png.length-12)]);
 const animatedWebp=Buffer.concat([webp,Buffer.from([65,78,73,77,0,0,0,0])]);animatedWebp.writeUInt32LE(animatedWebp.length-8,4);
 const huge=Buffer.from(png);huge.writeUInt32BE(5000,16);huge.writeUInt32BE(5000,20);
 const trailing=Buffer.concat([png,Buffer.from('extra')]);
 const corrupted=Buffer.from(png);const idat=corrupted.indexOf('IDAT');corrupted[idat+4]^=255;
 const fence={begin:vi.fn(async()=>true),finish:vi.fn(async()=>true)};const bucket:any={put:vi.fn(),get:vi.fn(),list:vi.fn(),delete:vi.fn()};
 const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(42)));
 for(const image of [url('png',animatedPng),url('webp',animatedWebp),url('gif',gif),url('png',png.subarray(0,32)),url('png',huge),url('png',trailing),url('png',corrupted)]) {
   await expect(putAgentImageDraft(bucket,fence,key,'a'.repeat(64),'thread',image)).rejects.toThrow();
 }
 expect(fence.begin).not.toHaveBeenCalled();expect(bucket.put).not.toHaveBeenCalled();
});

it('keeps a valid noisy JPEG when its first WebP encoding expands past the byte limit', async () => {
 const { randomBytes } = await import('node:crypto');
 const raw = randomBytes(1280 * 1280 * 3);
 const jpeg = await sharp(raw, { raw: { width: 1280, height: 1280, channels: 3 } }).jpeg({ quality: 65 }).toBuffer();
 expect(jpeg.length).toBeLessThan(1_000_000);
 const normalized = await normalizeAgentPreviewImage(url('jpeg', jpeg));
 const bytes = Buffer.from(normalized.split(',')[1], 'base64');
 expect(bytes.length).toBeLessThanOrEqual(1_000_000);
 expect(await sharp(bytes).metadata()).toMatchObject({ format: 'webp', width: 1280, height: 1280 });
});

it('recognizes valid JPEG bytes labelled as PNG and still encrypts only the re-encoded result', async () => {
 const jpeg = await sharp({create:{width:828,height:1124,channels:3,background:'#08bc68'}}).jpeg({ progressive: true }).toBuffer();
 const mislabeled = url('png', jpeg);
 const normalized = await normalizeAgentPreviewImage(mislabeled);
 expect(await sharp(Buffer.from(normalized.split(',')[1], 'base64')).metadata()).toMatchObject({format:'webp',width:828,height:1124});
 const saved = new Map<string,string>();
 const bucket:any = { put: async (key:string, value:string) => { saved.set(key,value); return {}; }, get: async (key:string) => { const value=saved.get(key); return value ? {size:value.length,text:async()=>value} : null; }, list:async()=>({objects:[]}),delete:async()=>{} };
 const fence={begin:async()=>true,finish:async()=>true};
 const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(42)));
 const id=await putAgentImageDraft(bucket,fence,key,'a'.repeat(64),'thread',mislabeled);
 const {getAgentImageDraft}=await import('../../experiments/agent-storage/images');
 const restored=await getAgentImageDraft(bucket,key,'a'.repeat(64),'thread',id);
 expect(restored).toMatch(/^data:image\/webp;base64,/);
 expect([...saved.values()][0]).not.toContain(jpeg.toString('base64'));
});
