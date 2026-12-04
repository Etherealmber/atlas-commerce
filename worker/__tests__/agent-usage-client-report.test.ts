import { expect, it } from 'vitest';
import { Hono } from 'hono';
import { registerAssistRoutes } from '../routes/assist';

it('ignores caller-reported tokens and returns only the server counter', async () => {
 const writes:string[]=[];
 const db={prepare(sql:string){return {bind(){return this;},async run(){writes.push(sql);return {};},async first(){return {username:'alice',daily_tokens:13,weekly_tokens:29,daily_date:new Date().toISOString().slice(0,10),weekly_start:(()=>{const d=new Date();d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10);})()};}};}};
 let valid=true; const app=new Hono<any>();
 registerAssistRoutes(app,{authFailReason:async()=>valid?'ok':'bad',sessionUserFromHeader:()=>({username:'alice',role:'user'}),clientIp:()=> 'test'} as any);
 const send=()=>app.request('/api/agent/usage',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({tokens:200000})},{DB:db});
 const res=await send(); const json:any=await res.json();
 expect(res.status).toBe(200); expect(json.data).toMatchObject({dailyUsed:13,weeklyUsed:29,reportedUsageIgnored:true});
 expect(writes.some(sql=>/UPDATE agent_controls SET daily_tokens/.test(sql))).toBe(false);
 valid=false;expect((await send()).status).toBe(401);
});
