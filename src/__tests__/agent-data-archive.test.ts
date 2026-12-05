import { expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildAgentDataArchive } from '../lib/agentDataArchive';
const client = () => ({
 listAgentThreads:async()=>({data:[{id:'a',title:'First'},{id:'b',title:'Second'}],meta:{storage:'supabase'}}),
 getAgentThread:async(id:string)=>({data:{messages:[{role:'user',text:`Hello ${id}`},{role:'assistant',text:'Saved answer'}]},meta:{storage:'supabase',version:'v1'}}),
 getAgentPreviewImage:async()=>({data:{}}),
});
it('packages all available server conversations into one archive with a scope disclosure',async()=>{
 const result=await buildAgentDataArchive(client(),()=>true);expect(result.conversations).toBe(2);expect(result.omitted).toBe(0);
 const files=unzipSync(result.bytes);expect(Object.keys(files)).toContain('conversation-1/conversation.html');expect(Object.keys(files)).toContain('conversation-2/messages.json');
 expect(strFromU8(files['conversation-2/messages.json'])).toContain('Hello b');expect(strFromU8(files['LISEZ-MOI.txt'])).toContain('20 maximum');
});
it('fails closed if the account changes or server list is incomplete',async()=>{
 await expect(buildAgentDataArchive(client(),()=>false)).rejects.toThrow('session');
 await expect(buildAgentDataArchive({...client(),listAgentThreads:async()=>({data:[],meta:{storage:'supabase',unreadable_count:1}})},()=>true)).rejects.toThrow('incomplet');
});
it('reports omitted images and rejects a changed snapshot',async()=>{
 const image='a'.repeat(32);
 const source=client();
 const withImage={...source,listAgentThreads:async()=>({data:[{id:'a',title:'First'}],meta:{storage:'supabase'}}),getAgentThread:async()=>({data:{messages:[{role:'user',text:'private',image_refs:[image]}]},meta:{storage:'supabase',version:'v1'}})};
 const result=await buildAgentDataArchive(withImage,()=>true);expect(result.omitted).toBe(1);
 const files=unzipSync(result.bytes);expect(strFromU8(files['LISEZ-MOI.txt'])).toContain('1 conversation(s) sans images');expect(strFromU8(files['conversation-1/messages.json'])).not.toContain(image);
 let count=0;
 await expect(buildAgentDataArchive({...withImage,getAgentThread:async()=>({data:{messages:[{role:'user',text:'private'}]},meta:{storage:'supabase',version:++count===1?'v1':'v2'}})},()=>true)).rejects.toThrow('changé');
});
