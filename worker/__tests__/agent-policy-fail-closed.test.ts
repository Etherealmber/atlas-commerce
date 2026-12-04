import { expect, it } from 'vitest';
import { agentAccessVerdict } from '../routes/assist';

it('fails closed if block controls or server quota cannot be read', async () => {
 const broken={prepare(){return {async run(){throw new Error('offline');}}}} as any;
 for (const role of ['user','admin','owner']) {
  const result=await agentAccessVerdict({} as any,broken,'alice',role);
  expect(result).toMatchObject({ok:false,status:503,payload:{code:'AGENT_POLICY_UNAVAILABLE'}});
 }
 const db={prepare(sql:string){return {bind(){return this;},async run(){return {};},async first(){return sql.includes('SELECT * FROM agent_controls')?{blocked:0,daily_tokens:2,weekly_tokens:3,daily_date:new Date().toISOString().slice(0,10),weekly_start:(()=>{const d=new Date();d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10);})()}:null;}};}} as any;
 const env={AGENT_QUOTA_HUB:{idFromName:()=>1,get:()=>({fetch:async()=>{throw Error('offline');}})}} as any;
 expect(await agentAccessVerdict(env,db,'alice','user')).toMatchObject({ok:false,status:503,payload:{code:'AGENT_POLICY_UNAVAILABLE'}});
 expect(await agentAccessVerdict(env,db,'alice','admin')).toEqual({ok:true});
 for (const response of [Response.json({}, {status:200}), Response.json({data:{initialized:true,dailyUsed:-1,weeklyUsed:0}}), Response.json({data:{initialized:true,dailyUsed:0,weeklyUsed:0}},{status:503})]) {
  const bad={AGENT_QUOTA_HUB:{idFromName:()=>1,get:()=>({fetch:async()=>response})}} as any;
  expect(await agentAccessVerdict(bad,db,'alice','user')).toMatchObject({ok:false,status:503});
 }
});
