import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('../lib/agentSupabaseDraft', () => ({ listAgentDraft: vi.fn(), tombstoneAgentDraft: vi.fn() }));
import { listAgentDraft, tombstoneAgentDraft } from '../lib/agentSupabaseDraft';
import { deleteActiveAgentConversations } from '../lib/agentConversationDeletion';
const env = {} as any;
beforeEach(() => { vi.resetAllMocks(); });
it('limits one deletion pass and leaves remaining conversations for an explicit retry', async () => {
  vi.mocked(listAgentDraft).mockResolvedValue(Array.from({length:20},(_,i)=>({id:`t${i}`,title:'',message_count:0,updated_at:''})));
  vi.mocked(tombstoneAgentDraft).mockResolvedValue();
  expect(await deleteActiveAgentConversations(env,'alice')).toEqual({removed:100,complete:false});
  expect(listAgentDraft).toHaveBeenCalledTimes(6);
  expect(tombstoneAgentDraft).toHaveBeenCalledTimes(100);
});
it('waits for the whole batch before reporting a partial failure', async () => {
  vi.mocked(listAgentDraft).mockResolvedValue([{id:'one',title:'',message_count:0,updated_at:''},{id:'two',title:'',message_count:0,updated_at:''}]);
  let done!: () => void;
  vi.mocked(tombstoneAgentDraft).mockRejectedValueOnce(new Error('unavailable')).mockImplementationOnce(() => new Promise<void>(resolve=>{done=resolve;}));
  const result=deleteActiveAgentConversations(env,'alice'); await Promise.resolve();
  let finished=false; void result.then(()=>{finished=true;}); await Promise.resolve(); expect(finished).toBe(false);
  done(); expect(await result).toEqual({removed:1,complete:false});
});
