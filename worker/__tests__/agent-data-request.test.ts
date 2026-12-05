import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import { registerAgentDataRequestRoutes } from '../routes/agentDataRequest';

afterEach(() => { vi.restoreAllMocks(); });
function setup() {
  const sqlite = new DatabaseSync(':memory:');
  const db: any = { prepare(sql: string) { let args: any[] = []; return { bind(...v: any[]) { args = v; return this; }, async run() { const result = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: Number(result.changes) } }; }, async first() { return sqlite.prepare(sql).get(...args) || null; } }; } };
  let user = 'alice', mailWorks = true; const mails: Array<{to:string;text:string}> = [];
  const app = new Hono<any>();
  registerAgentDataRequestRoutes(app, {authFailReason: async h => h ? 'ok' : 'bad',sessionUserFromHeader: () => ({username:user}),clientIp:()=> 'test-network',userMail:async()=>null,sendOtpMail:async (_env, opts)=> { mails.push(opts); return mailWorks; }});
  const env: any = { DB:db, JWT_SECRET:'s'.repeat(48), AGENT_EXPORT_PUBLIC_ORIGIN:'https://example.com', OTP_FROM:'security@example.com' };
  const post = (path:string, data:any, auth=true) => app.request(`/api/agent/data-request/${path}`, {method:'POST',headers:{'Content-Type':'application/json',...(auth ? {Authorization:'Bearer test'} : {})},body:JSON.stringify(data)}, env);
  return { sqlite, post, mails, env, setUser: (name:string) => {user=name;}, setMail:(ok:boolean)=>{mailWorks=ok;} };
}
it('requires login, verifies email and atomically consumes the one-hour account-bound link', async () => {
  const clock=vi.spyOn(Date,'now').mockReturnValue(1_800_000_000_000); const s=setup();
  try {
    expect((await s.post('email',{email:'a@example.com'},false)).status).toBe(401);
    expect((await s.post('email',{})).status).toBe(400);
    expect((await s.post('email',{email:'a@example.com'})).status).toBe(200);
    const code=s.mails[0].text.match(/\b\d{8}\b/)![0];
    expect((await s.post('confirm-email',{code:'00000000' === code ? '00000001' : '00000000'})).status).toBe(400);
    expect((await s.post('confirm-email',{code})).status).toBe(200);
    const token=s.mails[1].text.match(/agent-export=([a-f0-9]{64})/)![1];
    expect((await s.post('confirm-email',{code})).status).toBe(400);
    expect((await s.post('redeem',{token},false)).status).toBe(401);
    s.setUser('bob'); expect((await s.post('redeem',{token})).status).toBe(400);
    s.setUser('alice'); expect((await s.post('redeem',{token})).status).toBe(200);
    expect((await s.post('redeem',{token})).status).toBe(400);
    clock.mockReturnValue(1_800_000_061_000);
    expect((await s.post('email',{email:'a@example.com'})).status).toBe(200);
    const code2=s.mails[2].text.match(/\b\d{8}\b/)![0];
    expect((await s.post('confirm-email',{code:code2})).status).toBe(200);
    const token2=s.mails[3].text.match(/agent-export=([a-f0-9]{64})/)![1];
    clock.mockReturnValue(1_800_003_661_000);
    expect((await s.post('redeem',{token:token2})).status).toBe(400);
  } finally { s.sqlite.close(); }
});
it('does not claim delivery or leave usable challenges after transport failure',async()=>{
 const s=setup(); try { s.setMail(false); expect((await s.post('email',{email:'a@example.com'})).status).toBe(503); const code=s.mails[0].text.match(/\b\d{8}\b/)![0]; expect((await s.post('confirm-email',{code})).status).toBe(400); } finally { s.sqlite.close(); }
});
it('revokes the download link when its delivery fails and locks out repeated wrong codes',async()=>{
 const s=setup(); try {
  expect((await s.post('email',{email:'a@example.com'})).status).toBe(200);
  const code=s.mails[0].text.match(/\b\d{8}\b/)![0]; s.setMail(false);
  expect((await s.post('confirm-email',{code})).status).toBe(503);
  const token=s.mails[1].text.match(/agent-export=([a-f0-9]{64})/)![1];
  expect((await s.post('redeem',{token})).status).toBe(400);
 } finally {s.sqlite.close();}
});
it('limits attempts on each verification code',async()=>{
 const s=setup();try {
  await s.post('email',{email:'a@example.com'});const code=s.mails[0].text.match(/\b\d{8}\b/)![0];const wrong=code==='00000000'?'00000001':'00000000';
  for(let i=0;i<5;i++) expect((await s.post('confirm-email',{code:wrong})).status).toBe(400);
  expect((await s.post('confirm-email',{code})).status).toBe(400); expect(s.mails).toHaveLength(1);
 } finally {s.sqlite.close();}
});
