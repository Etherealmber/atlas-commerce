import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('limits the Agent key inventory to metadata and skips production mutation jobs', () => {
  const workflow = readFileSync('.github/workflows/d1-migrations-apply.yml', 'utf8');
  expect(workflow).toContain("inputs.action != 'agent-key-inventory'");
  const job = workflow.slice(workflow.indexOf('\n  agent-key-inventory:\n'));
  expect(job).toContain("if: inputs.action == 'agent-key-inventory'");
  expect(job).toContain('/workers/scripts/company-stock/secrets');
  expect(job).toContain('unset AGENT_KEY_BACKUP');
  expect(job).not.toMatch(/wrangler|curl[^\n]*(-X|--request)\s+(PUT|POST|PATCH|DELETE)|echo[^\n]*\$AGENT_KEY_BACKUP/i);
});
