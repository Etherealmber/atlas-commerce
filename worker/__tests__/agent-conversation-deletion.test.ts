import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { registerAssistRoutes } from '../routes/assist';
import { agentAccountId, agentCleanupQueueDraft, agentUploadFenceDraft, getAgentDraft, putAgentDraft, putAgentTranscriptDraft } from '../lib/agentSupabaseDraft';
import { putAgentImageDraft } from '../../experiments/agent-storage/images';
import { runAgentCleanupDraft } from '../../experiments/agent-storage/cleanup';

afterEach(() => vi.unstubAllGlobals());
it('OTP deletes multiple pages of only the caller’s active conversations and queues encrypted R2 images, with safe retry', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync('supabase/agent-preparation.sql', 'utf8'));
    await db.exec(readFileSync('supabase/agent-rpc-draft.sql', 'utf8'));
    let failTombstone = false;
    const calls: Record<string, string[]> = {
      atlas_agent_put: ['p_account','p_thread','p_payload','p_expected_version','p_summary'], atlas_agent_get: ['p_account','p_thread'], atlas_agent_list: ['p_account','p_limit'],
      atlas_agent_transcript_put: ['p_account','p_thread','p_payload','p_expected_version'], atlas_agent_tombstone: ['p_account','p_thread'],
      atlas_agent_upload_begin: ['p_account','p_thread','p_image'], atlas_agent_upload_finish: ['p_account','p_thread','p_image','p_removed'],
      atlas_agent_expire: ['p_limit'], atlas_agent_cleanup_claim: ['p_token','p_limit'], atlas_agent_cleanup_finish: ['p_account','p_thread','p_token','p_complete'],
    };
    vi.stubGlobal('fetch', vi.fn(async (url: any, options: any) => {
      const name=String(url).split('/').pop()!; const args=calls[name]; if (!args) throw new Error('unexpected RPC');
      const body=JSON.parse(options.body);
      if (name === 'atlas_agent_tombstone' && failTombstone) { failTombstone=false; return new Response('',{status:503}); }
      return Response.json((await db.query<any>(`select public.${name}(${args.map((_, i) => `$${i+1}`).join(',')}) as v`, args.map(k=>body[k]))).rows[0].v);
    }));
    const objects = new Map<string,string>();
    const bucket: any = {
      put: vi.fn(async (key:string,value:string) => {objects.set(key,value);return {};}),
      get: vi.fn(async (key:string) => {const value=objects.get(key);return value===undefined?null:{size:value.length,text:async()=>value};}),
      list: vi.fn(async ({prefix}:any) => ({objects:[...objects.keys()].filter(key=>key.startsWith(prefix)).map(key=>({key})),truncated:false})),
      delete: vi.fn(async (keys:string|string[]) => { for(const key of Array.isArray(keys)?keys:[keys]) objects.delete(key); }),
    };
    const env:any={ENVIRONMENT:'production',AGENT_HISTORY_STORAGE:'supabase',AGENT_CLEANUP_ENABLED:'1',SUPABASE_JOURNAL_URL:'https://project.supabase.co',SUPABASE_JOURNAL_SECRET_KEY:'sb_secret_test',AGENT_HISTORY_ENCRYPTION_KEY:btoa(String.fromCharCode(...new Uint8Array(32).fill(42))),IMAGES:bucket,DB:{}};
    for(let i=0;i<23;i++) await putAgentDraft(env,'alice',`t${i}`,JSON.stringify({messages:[]}),null,{title:`Thread ${i}`,message_count:0});
    await db.query("update public.atlas_agent_conversations set last_activity_at=now()-interval '31 days' where account_id=$1 and thread_id='t22'",[await agentAccountId('alice')]);
    await putAgentDraft(env,'bob','other',JSON.stringify({messages:[]}),null,{title:'Bob',message_count:0});
    await putAgentTranscriptDraft(env,'alice','t0','encrypted model history',null);
    const dataUrl='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWMQkdP4D8IACV8CsyEAFtAAAAAASUVORK5CYII=';
    const imageId=await putAgentImageDraft(bucket,agentUploadFenceDraft(env),env.AGENT_HISTORY_ENCRYPTION_KEY,await agentAccountId('alice'),'t0',dataUrl);
    objects.set('agent/alice/old.json','legacy');
    const audits:any[]=[]; let valid=true;
    const app=new Hono<any>(); registerAssistRoutes(app,{authFailReason:async()=>valid?'ok':'invalid',clientIp:()=>'',sessionUserFromHeader:()=>({username:'alice',role:'user'}),verifyDeleteOtp:async (_db:any,_type:any,_user:any,otp:string)=>otp==='123456'?{ok:true}:{ok:false,status:400,error:'bad otp'},writeAudit:async (_db:any,event:any)=>audits.push(event)} as any);
    const request=(otp:string)=>app.request('/api/settings/agent-data/delete',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({otp})},env);
    valid=false; expect((await request('123456')).status).toBe(401); valid=true;
    expect((await request('bad')).status).toBe(400);
    failTombstone=true; const partial=await request('123456'); expect(partial.status).toBe(503); expect((await partial.json() as any).code).toBe('AGENT_DELETE_INCOMPLETE');
    const retry=await request('123456'); expect(retry.status).toBe(200); expect((await retry.json() as any).data.image_cleanup_pending).toBe(true);
    expect(await getAgentDraft(env,'alice','t0')).toBeNull(); expect(await getAgentDraft(env,'bob','other')).not.toBeNull();
    expect((await db.query<any>('select count(*)::int n from public.atlas_agent_transcripts')).rows[0].n).toBe(0);
    expect(objects.has(`agent-images/v1/${await agentAccountId('alice')}/t0/${imageId}`)).toBe(true);
    expect((await db.query<any>("select deleted_at from public.atlas_agent_conversations where account_id=$1 and thread_id='t22'",[await agentAccountId('alice')])).rows[0].deleted_at).toBeNull();
    for(let i=0;i<3;i++) await runAgentCleanupDraft(agentCleanupQueueDraft(env),bucket);
    expect((await db.query<any>("select deleted_at from public.atlas_agent_conversations where account_id=$1 and thread_id='t22'",[await agentAccountId('alice')])).rows[0].deleted_at).not.toBeNull();
    expect(objects.has(`agent-images/v1/${await agentAccountId('alice')}/t0/${imageId}`)).toBe(false);
    expect(objects.get('agent/alice/old.json')).toBe('legacy');
    expect(audits).toHaveLength(1);
  } finally { await db.close(); }
});
