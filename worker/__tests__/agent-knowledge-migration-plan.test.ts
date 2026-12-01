import { expect, it } from 'vitest';
import { planKnowledgeMigrationDraft, type KnowledgeSnapshotDraft } from '../lib/agentKnowledgeMigrationDraft';
const namespace='a'.repeat(32);
const snapshot=():KnowledgeSnapshotDraft => ({
 memory:[{id:1,username:'alice',scope:'user',content:'private',created_at:'2026-01-01'}, {id:2,username:'alice',scope:'org',content:'shared',created_at:'2026-01-02'}],
 context:[{scope:'org',text:'context',updated_at:'2026-01-03'}],guardrails:[{id:3,rule:'rule',active:0,created_at:'2026-01-04'}],
 toolPrefs:[{tool:'stock',enabled:0,updated_at:'2026-01-05'}],docs:[{id:4,name:'doc',content:'original text',chars:13,created_at:'2026-01-06'}],
});
it('plans complete scoped records with stable IDs and preserves original fields', async()=>{
 const input=snapshot(), map={alice:'user:7'};const plan=await planKnowledgeMigrationDraft(namespace,input,map);
 expect(plan).toHaveLength(6);expect(plan).toEqual(await planKnowledgeMigrationDraft(namespace,input,map));
 expect(new Set(plan.map(x=>x.id)).size).toBe(6);expect(plan.every(x=>/^[a-f0-9]{32}$/.test(x.id))).toBe(true);
 expect(plan[0].scope.owner).toBe('user:7');expect(plan.slice(1).every(x=>x.scope.owner==='org')).toBe(true);
 expect(JSON.parse(plan[3].value)).toEqual(input.guardrails[0]);expect(JSON.parse(plan[5].value)).toEqual(input.docs[0]);
 expect((await planKnowledgeMigrationDraft('b'.repeat(32),input,map))[0].id).not.toBe(plan[0].id);
});
it('fails rather than skip orphaned, duplicate, oversized or malformed source data',async()=>{
 await expect(planKnowledgeMigrationDraft(namespace,snapshot(),{})).rejects.toThrow();
 const dup=snapshot();dup.memory.push({...dup.memory[0],username:'bob'});await expect(planKnowledgeMigrationDraft(namespace,dup,{alice:'user:7',bob:'user:8'})).rejects.toThrow();
 const collision=snapshot();collision.memory.push({...collision.memory[0],id:99,username:'bob'});await expect(planKnowledgeMigrationDraft(namespace,collision,{alice:'user:7',bob:'user:7'})).rejects.toThrow();
 const bad=snapshot();bad.guardrails[0].active=2;await expect(planKnowledgeMigrationDraft(namespace,bad,{alice:'user:7'})).rejects.toThrow();
 const large=snapshot();large.docs[0].content='x'.repeat(100001);await expect(planKnowledgeMigrationDraft(namespace,large,{alice:'user:7'})).rejects.toThrow();
});
