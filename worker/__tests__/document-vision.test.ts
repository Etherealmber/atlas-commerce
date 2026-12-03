import { afterEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { extractDocumentVision, readVisionRequest } from '../lib/documentVision';

afterEach(() => vi.unstubAllGlobals());
const image = async () => `data:image/png;base64,${(await sharp({create:{width:8,height:8,channels:3,background:'#fff'}}).png().toBuffer()).toString('base64')}`;
it('forwards decoded image to Qwen and returns only bounded recognized identity fields', async () => {
 const fetcher = vi.fn(async (_url: any, init: any) => { const body = JSON.parse(init.body); expect(body.model).toBe('qwen/qwen3.8-27b'); expect(body.messages[1].content[1].image_url.url).toMatch(/^data:image\/webp;base64,/); return Response.json({choices:[{message:{content:JSON.stringify({is_document:true,fields:{first_name:'Ali',national_id:'AB123456',date_of_birth:'not-a-date',extra:'ignored'}})}}]}); });
 vi.stubGlobal('fetch',fetcher);
 const result=await extractDocumentVision({GROQ_API_KEY:'test'},'identity',[await image()]);
 expect(result).toEqual({found:true,fields:{first_name:'Ali',national_id:'AB123456'},items:[]}); expect(fetcher).toHaveBeenCalledOnce();
});
it('distinguishes no document from provider failure and does not invent fields', async () => {
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({choices:[{message:{content:'{"is_document":false,"fields":{"national_id":"AB123456"}}'}}]})));
 expect(await extractDocumentVision({GROQ_API_KEY:'test'},'identity',[await image()])).toEqual({found:false,fields:{},items:[]});
 await expect(extractDocumentVision({},'invoice',[await image()])).rejects.toMatchObject({code:'DOCUMENT_AI_UNAVAILABLE'});
});
it('bounds raw JSON and refuses malformed images before model dispatch', async () => {
 const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 await expect(extractDocumentVision({GROQ_API_KEY:'test'},'invoice',['data:image/png;base64,AAAA'])).rejects.toMatchObject({code:'DOCUMENT_INVALID'});
 await expect(readVisionRequest(new Request('http://local',{method:'POST',body:'x'.repeat(4_010_001)}))).rejects.toMatchObject({code:'DOCUMENT_TOO_LARGE'});
 expect(fetcher).not.toHaveBeenCalled();
});

it('handles a synthetic non-document image without fabricating identity or invoice fields (mock provider)', async () => {
 const logo = await sharp({create:{width:240,height:140,channels:3,background:'#245090'}})
   .composite([{input:Buffer.from('<svg width="240" height="140"><circle cx="120" cy="70" r="40" fill="#f5d033"/></svg>')}]).png().toBuffer();
 const input=`data:image/png;base64,${logo.toString('base64')}`;
 const fetcher=vi.fn(async (_url:any,init:any) => {
   const req=JSON.parse(init.body);
   expect(req.reasoning_effort).toBe('none');
   expect(req.messages[0].content).toContain('upside-down or mirrored');
   expect(req.messages[1].content[1].image_url.url).toMatch(/^data:image\/webp;base64,/);
   return Response.json({choices:[{message:{content:'{"is_document":false,"fields":{}}'}}]});
 });
 vi.stubGlobal('fetch',fetcher);
 for (const kind of ['identity','invoice'] as const) expect(await extractDocumentVision({GROQ_API_KEY:'test'},kind,[input])).toEqual({found:false,fields:{},items:[]});
 expect(fetcher).toHaveBeenCalledTimes(2);
});
it('rejects an ambiguous response rather than claiming there is no data', async () => {
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({choices:[{message:{content:'{"fields":{}}'}}]})));
 await expect(extractDocumentVision({GROQ_API_KEY:'test'},'identity',[await image()])).rejects.toMatchObject({code:'DOCUMENT_AI_INVALID'});
});
