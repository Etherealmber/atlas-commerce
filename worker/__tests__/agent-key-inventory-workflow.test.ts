import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('limits the Agent key inventory to metadata and skips production mutation jobs', () => {
  const workflow = readFileSync('.github/workflows/d1-migrations-apply.yml', 'utf8');
  expect(workflow).toContain("inputs.action != 'agent-key-inventory'");
  const job = workflow.split('\n  agent-key-inventory:\n')[1].split('\n  agent-key-create:\n')[0];
  expect(job).toContain("if: inputs.action == 'agent-key-inventory'");
  expect(job).toContain('/workers/scripts/company-stock/secrets');
  expect(job).toContain('unset AGENT_KEY_BACKUP');
  expect(job).not.toMatch(/wrangler|curl[^\n]*(-X|--request)\s+(PUT|POST|PATCH|DELETE)|echo[^\n]*\$AGENT_KEY_BACKUP/i);
});


it('requires explicit confirmation and rejects an existing Agent binding before provisioning', () => {
  const workflow = readFileSync('.github/workflows/d1-migrations-apply.yml', 'utf8');
  expect(workflow).toContain("inputs.action != 'agent-key-create'");
  const job = workflow.split('\n  agent-key-create:\n')[1];
  expect(job).toContain("if: inputs.action == 'agent-key-create'");
  expect(job).toContain("!= 'CREATE-AGENT-KEY'");
  expect(job).toContain('Agent key already exists; refusing to overwrite.');
  expect(job).toContain('Agent binding already exists; refusing to overwrite.');
  expect(job).toContain('openssl rand -base64 32');
  expect(job).not.toContain('wrangler deploy');
});
