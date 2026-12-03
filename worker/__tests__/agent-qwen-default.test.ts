import { expect,it } from 'vitest';
import { DEFAULT_AGENT_MODEL,groqChat,groqChatWithTools,groqChatStreamWithTools } from '../lib/assist';

it('uses Qwen for text, tools, streaming and vision without dropping images or changing models',async()=>{
 const calls:any[]=[];
 const fetcher:typeof fetch=async(_url,init)=>{
  const body=JSON.parse(String(init?.body));calls.push(body);
  if(body.stream) return new Response('data: '+JSON.stringify({model:DEFAULT_AGENT_MODEL,choices:[{delta:{content:'ok'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  return Response.json({model:DEFAULT_AGENT_MODEL,choices:[{message:{content:'ok'}}]});
 };
 await groqChat({apiKey:'x',system:'s',message:'m',fetchImpl:fetcher});
 await groqChatWithTools({apiKey:'x',system:'s',message:'m',tools:[],executor:async()=>({ok:true}),fetchImpl:fetcher});
 await groqChatStreamWithTools({apiKey:'x',system:'s',message:'m',tools:[],executor:async()=>({ok:true}),onToken:()=>{},fetchImpl:fetcher});
 await groqChat({apiKey:'x',model:DEFAULT_AGENT_MODEL,system:'s',message:'m',images:['data:image/png;base64,AAA='],fetchImpl:fetcher});
 expect(calls.map(c=>c.model)).toEqual(Array(4).fill(DEFAULT_AGENT_MODEL));
 expect(calls[3].messages[1].content[1].image_url.url).toBe('data:image/png;base64,AAA=');
 const failed:typeof fetch=async(_url,init)=>{calls.push(JSON.parse(String(init?.body)));return new Response('bad request',{status:400});};
 const before=calls.length;
 await expect(groqChat({apiKey:'x',model:DEFAULT_AGENT_MODEL,system:'s',message:'m',images:['data:image/png;base64,AAA='],fetchImpl:failed})).rejects.toThrow();
 expect(calls.length).toBe(before+1);expect(calls.at(-1).messages[1].content[1].type).toBe('image_url');
 await expect(groqChat({apiKey:'x',model:DEFAULT_AGENT_MODEL,system:'s',message:'m',images:Array(4).fill('data:image/png;base64,AAA='),fetchImpl:fetcher})).rejects.toThrow('trois images');
});

it('classifies provider failures safely even with quota guards', async () => {
 const { AgentProviderError,agentFailureDetails } = await import('../lib/assist');
 const fetcher:typeof fetch = async()=>new Response('secret upstream response', {status:429});
 const roundGuard:any = async (_request:any,dispatch:any) => (await dispatch()).value;
 let caught:unknown;
 try { await groqChat({apiKey:'x',system:'s',message:'m',images:['data:image/png;base64,AAA='],fetchImpl:fetcher,roundGuard}); } catch(e) { caught=e; }
 expect(caught).toBeInstanceOf(AgentProviderError);
 expect(agentFailureDetails(caught,'provider')).toMatchObject({code:'AGENT_PROVIDER_RATE_LIMIT'});
 expect(JSON.stringify(agentFailureDetails(caught,'provider'))).not.toContain('secret');
 expect(agentFailureDetails(new Error('x'),'history').code).toBe('AGENT_STORAGE_UNAVAILABLE');
 expect(agentFailureDetails(new Error('x'),'transcript').code).toBe('AGENT_STORAGE_UNAVAILABLE');
 expect(agentFailureDetails(new Error('x'),'audit').code).toBe('AGENT_AUDIT_UNAVAILABLE');
});
