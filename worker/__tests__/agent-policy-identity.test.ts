import { expect, it } from 'vitest';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';

it('returns the authenticated account row ID, never a caller-supplied ID', async () => {
  const seen: unknown[] = [];
  const db = { prepare(sql: string) {
    let args: unknown[] = [];
    return { bind(...values: unknown[]) { args = values; return this; }, async run() { return {}; }, async first() {
      if (sql.includes('FROM agent_controls')) return {blocked:0,daily_tokens:0,weekly_tokens:0};
      if (sql.includes('SELECT id FROM app_users')) { seen.push(args[0]); return args[0] === 'alice' ? { id: 47 } : null; }
      return null;
    } };
  } };
  let user = 'alice';
  const app = new Hono<any>(); registerAssistRoutes(app, { authFailReason: async () => 'ok', sessionUserFromHeader: () => ({ username: user, role: 'user' }), clientIp: () => 'test' } as any);
  const get = async () => { const res=await app.request('/api/agent/policy?userId=999', { headers: { Authorization: 'Bearer test' } }, { DB: db }); expect(res.headers.get('cache-control')).toBe('no-store'); return await res.json() as any; };
  expect((await get()).data.userId).toBe(47);
  user = 'owner'; expect((await get()).data.userId).toBeNull();
  expect(seen).toEqual(['alice', 'owner']);
});


it('does not cache and fails closed when policy storage is unavailable', async () => {
  const db={prepare(){return {run:async()=>{throw Error('offline');}}}};
  const app=new Hono<any>(); registerAssistRoutes(app,{authFailReason:async()=> 'ok',sessionUserFromHeader:()=>({username:'alice',role:'user'}),clientIp:()=> 'test'} as any);
  const res=await app.request('/api/agent/policy',{headers:{Authorization:'Bearer test'}},{DB:db});
  expect(res.status).toBe(503);expect(res.headers.get('cache-control')).toBe('no-store');expect(await res.json()).toMatchObject({code:'AGENT_POLICY_UNAVAILABLE'});
});

it('advertises quota charts only in the explicitly enabled isolated preview', async () => {
  const db={prepare(sql:string){return {bind(){return this;},async run(){return {};},async first(){return sql.includes('SELECT id FROM app_users')?{id:7}:sql.includes('FROM agent_controls')?{blocked:0,daily_tokens:0,weekly_tokens:0}:null;}};}};
  const app=new Hono<any>();registerAssistRoutes(app,{authFailReason:async()=> 'ok',sessionUserFromHeader:()=>({username:'alice',role:'user'}),clientIp:()=> 'test'} as any);
  const env:any={DB:db,ENVIRONMENT:'agent-storage-test',AGENT_STORAGE_PREVIEW:'1',AGENT_QUOTA_PREVIEW:'1'};
  const get=async()=>await (await app.request('/api/agent/policy',{headers:{Authorization:'Bearer test'}},env)).json() as any;
  expect((await get()).data.quotaPreview).toBe(true);
  env.ENVIRONMENT='production';expect((await get()).data.quotaPreview).toBeUndefined();
  env.ENVIRONMENT='agent-storage-test';env.ATLAS_DEMO='1';expect((await get()).data.quotaPreview).toBeUndefined();
});
