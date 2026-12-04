import { expect, it, vi } from 'vitest';
import { handleWebhook, selectEvent, verifySignature, type Env } from '../../apps/github-issue-agent/worker';
const cfg:any = { GITHUB_REPOSITORY:'Etherealmber/atlas-commerce',GITHUB_INSTALLATION_ID:'12',GITHUB_ALLOWED_AUTHORS:'alice',GITHUB_AGENT_MENTION:'@atlas-agent' };
const payload = () => ({ repository:{full_name:cfg.GITHUB_REPOSITORY},installation:{id:12},sender:{login:'alice',type:'User'},action:'created',issue:{number:4},comment:{body:'@atlas-agent explique le bug'} });
async function signature(secret:string, body:string) { const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']); const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(body))); return 'sha256='+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''); }
it('accepts only signed webhooks from the configured repository, installation, author and mention', async () => {
 const p=payload(); const text=JSON.stringify(p); const sig=await signature('secret',text);
 expect(await verifySignature('secret',new TextEncoder().encode(text),sig)).toBe(true);
 expect(await verifySignature('other',new TextEncoder().encode(text),sig)).toBe(false);
 expect(selectEvent('issue_comment',p,cfg)).toEqual({repo:cfg.GITHUB_REPOSITORY,issue:4,text:'explique le bug'});
 expect(selectEvent('issue_comment',{...p,sender:{login:'bob',type:'User'}},cfg)).toBeNull();
 expect(selectEvent('issue_comment',{...p,issue:{number:4,pull_request:{}}},cfg)).toBeNull();
 expect(selectEvent('issue_comment',{...p,sender:{login:'alice',type:'Bot'}},cfg)).toBeNull();
 expect(selectEvent('issue_comment',{...p,comment:{body:'@atlas-agent-other test'}},cfg)).toBeNull();
 expect(selectEvent('issues',{...p,action:'opened',issue:{number:4,body:'@atlas-agent question'}},cfg)?.text).toBe('question');
});
it('claims a delivery once, ignores duplicates and never dispatches invalid signatures', async () => {
 const deliveries=new Set<string>(); const bodies=new Set<string>(); const statuses:string[]=[];
 const db:any={prepare(sql:string){let values:any[]=[];return {bind(...args:any[]){values=args;return this;},async run(){if(sql.startsWith('INSERT OR IGNORE')) {if(deliveries.has(values[0]) || bodies.has(values[1])) return {meta:{changes:0}};deliveries.add(values[0]);bodies.add(values[1]);return {meta:{changes:1}};} if(sql.startsWith('UPDATE')) statuses.push(values[0]); return {meta:{changes:1}};}};}};
 const env={...cfg,DB:db,WEBHOOK_SECRET:'secret',GITHUB_APP_ID:'9',GITHUB_APP_PRIVATE_KEY:'not-used',GROQ_API_KEY:'test'} as Env;
 const body=JSON.stringify(payload()); const sig=await signature('secret',body); const dispatch=vi.fn(async()=>{}); const pending:Promise<unknown>[]=[];
 const request=(sign:string, id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') => new Request('https://example.test/github/webhook',{method:'POST',body,headers:{'x-github-event':'issue_comment','x-github-delivery':id,'x-hub-signature-256':sign}});
 expect((await handleWebhook(request('sha256='+'0'.repeat(64)),env,{waitUntil:p=>pending.push(p)},dispatch)).status).toBe(401);
 expect((await handleWebhook(request(sig),env,{waitUntil:p=>pending.push(p)},dispatch)).status).toBe(202);
 expect((await handleWebhook(request(sig),env,{waitUntil:p=>pending.push(p)},dispatch)).status).toBe(200);
 expect((await handleWebhook(request(sig,'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),env,{waitUntil:p=>pending.push(p)},dispatch)).status).toBe(200);
 await Promise.all(pending); expect(dispatch).toHaveBeenCalledTimes(1); expect(statuses).toEqual(['posted']);
});
it('posts one synthetic issue reply through mocked Groq and GitHub without exposing secrets', async () => {
 const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const der=new Uint8Array(await crypto.subtle.exportKey('pkcs8',keys.privateKey));
 const privateKey='-----BEGIN PRIVATE KEY-----\n'+btoa(String.fromCharCode(...der))+'\n-----END PRIVATE KEY-----';
 const db:any={prepare(){return {bind(){return this;},async run(){return {meta:{changes:1}};}};}};
 const env={...cfg,DB:db,WEBHOOK_SECRET:'secret',GITHUB_APP_ID:'9',GITHUB_APP_PRIVATE_KEY:privateKey,GROQ_API_KEY:'fake-key'} as Env;
 const requests:any[]=[];
 vi.stubGlobal('fetch',vi.fn(async (url:any,init:any)=>{ requests.push({url,init}); if(new URL(String(url)).hostname === 'api.groq.com') return Response.json({choices:[{message:{content:'Voici une piste à vérifier.'}}]}); if(new URL(String(url)).hostname === 'api.github.com' && new URL(String(url)).pathname === '/app/installations/12/access_tokens') return Response.json({token:'fake-installation-token'}); return Response.json({id:42}); }));
 try {
  const body=JSON.stringify(payload()), sign=await signature('secret',body), pending:Promise<unknown>[]=[];
  const request=new Request('https://example.test/github/webhook',{method:'POST',body,headers:{'x-github-event':'issue_comment','x-github-delivery':'cccccccc-cccc-cccc-cccc-cccccccccccc','x-hub-signature-256':sign}});
  expect((await handleWebhook(request,env,{waitUntil:p=>pending.push(p)})).status).toBe(202); await Promise.all(pending);
  expect(requests).toHaveLength(3);
  expect(JSON.parse(requests[0].init.body).model).toBe('qwen/qwen3.8-27b');
  expect(requests[2].url).toBe('https://api.github.com/repos/Etherealmber/atlas-commerce/issues/4/comments');
  const comment=JSON.parse(requests[2].init.body).body;
  expect(comment).toContain('Voici une piste'); expect(comment).not.toContain('fake-key'); expect(comment).not.toContain('PRIVATE KEY');
 } finally { vi.unstubAllGlobals(); }
});
