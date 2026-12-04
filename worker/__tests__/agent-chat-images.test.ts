import { expect,it,vi } from 'vitest';
import { Hono } from 'hono';
import sharp from 'sharp';
import { registerAssistRoutes } from '../routes/assist';
import { prepareAgentChatImages } from '../lib/agentChatImages';

it('rejects invalid, oversized and excess images without silently dropping or truncating them',async()=>{
 expect(await prepareAgentChatImages(undefined)).toEqual({ok:true,images:[]});
 expect(await prepareAgentChatImages('data:image/png;base64,AAA=')).toEqual({ok:false,code:'AGENT_IMAGE_INVALID',reason:'format'});
 expect(await prepareAgentChatImages(Array(4).fill('data:image/png;base64,AAA='))).toEqual({ok:false,code:'AGENT_IMAGE_LIMIT'});
 expect(await prepareAgentChatImages(['data:image/png;base64,AAA='])).toEqual({ok:false,code:'AGENT_IMAGE_INVALID',reason:'dimensions'});
 expect(await prepareAgentChatImages(['data:image/png;base64,'+'A'.repeat(1_400_000)])).toEqual({ok:false,code:'AGENT_IMAGE_INVALID',reason:'bytes'});
});

it('normalizes valid image input before forwarding it',async()=>{
 const png=await sharp({create:{width:12,height:8,channels:3,background:'#d43'}}).png().toBuffer();
 const result=await prepareAgentChatImages([`data:image/png;base64,${png.toString('base64')}`]);
 expect(result.ok).toBe(true);
 if(!result.ok) throw Error('image rejected');
 expect(result.images[0]).toMatch(/^data:image\/webp;base64,/);
 expect(await sharp(Buffer.from(result.images[0].split(',')[1],'base64')).metadata()).toMatchObject({width:12,height:8,format:'webp'});
});

it('rejects malformed images before provider dispatch on buffered and streaming routes',async()=>{
 const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 try {
  const app=new Hono<any>();registerAssistRoutes(app,{sessionUserFromHeader:()=>({username:'alice',role:'owner'}),clientIp:()=> 'test',writeAudit:async()=>{}} as any);
  const db:any={prepare:(sql:string)=>({bind(){return this;},async run(){return {success:true};},async first(){return sql.includes('FROM agent_controls')?{blocked:0,daily_tokens:0,weekly_tokens:0}:null;}})};
  const env:any={GROQ_API_KEY:'test',DB:db};
  for(const route of ['/api/assist/chat','/api/assist/chat/stream']) {
   const req=(images:unknown)=>app.request(route,{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({message:'hello',images})},env);
   const bad=await req(['not-an-image']);expect(bad.status).toBe(400);expect(await bad.json()).toMatchObject({code:'AGENT_IMAGE_INVALID', diagnostic: {reason:'format'}});
   const many=await req(Array(4).fill('data:image/png;base64,AAA='));expect(many.status).toBe(400);expect(await many.json()).toMatchObject({code:'AGENT_IMAGE_LIMIT'});
  }
  expect(fetcher).not.toHaveBeenCalled();
 } finally {vi.unstubAllGlobals();}
});

it('sends normalized plaintext image data to Groq, not encrypted storage envelopes', async () => {
 const { groqChat } = await import('../lib/assist');
 const png = await sharp({ create: { width: 15, height: 9, channels: 3, background: '#12ad34' } }).png().toBuffer();
 const result = await prepareAgentChatImages([`data:image/png;base64,${png.toString('base64')}`]);
 if (!result.ok) throw Error('image rejected');
 const fetchImpl = vi.fn(async (_url: any, init: any) => {
   const request = JSON.parse(init.body);
   const part = request.messages[1].content.find((p: any) => p.type === 'image_url');
   expect(part.image_url.url).toBe(result.images[0]);
   const decoded = Buffer.from(part.image_url.url.split(',')[1], 'base64');
   expect(await sharp(decoded).metadata()).toMatchObject({ format: 'webp', width: 15, height: 9 });
   return Response.json({ choices: [{ message: { content: 'Image analysée.' } }], usage: { prompt_tokens: 20, completion_tokens: 5 } });
 });
 await groqChat({ apiKey: 'fake', system: 'test', message: 'Que voyez-vous ?', images: result.images, fetchImpl: fetchImpl as any });
 expect(fetchImpl).toHaveBeenCalledOnce();
});
