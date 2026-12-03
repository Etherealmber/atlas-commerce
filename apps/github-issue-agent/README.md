# Atlas Agent for GitHub issues (standalone Worker, not enabled)

This is an independently deployed GitHub App webhook, not a GitHub Actions workflow. On an explicitly authorized mention in an issue or new issue comment, it sends that text to Groq and posts one generated reply in the same issue. It does not read repository files, browse, access ERP data, execute commands, change code, labels, issues or pull requests. It cannot verify claims in an issue. It does not use the existing commerce Worker, keys, D1 database, or Agent history.

**Status:** code preparation only; no GitHub App, Cloudflare Worker, database, installation, credentials or webhook has been created or deployed by this change. The bot username is determined by GitHub, and the configured mention must match the actual mention form. Existing issue triage is separate and unchanged.

## Security and privacy

- Create a separate GitHub App with only **Issues: read and write** and **Metadata: read** permissions. Subscribe to `issues` and `issue_comment`. Install only on the intended repository. This posts comments; it does not modify issues or code.
- The webhook validates GitHub's HMAC SHA-256 signature before parsing, limits body size, and checks the exact configured installation, repository and explicit allowlist of trusted author logins. Bot senders and pull requests are ignored. Set `GITHUB_AGENT_MENTION` to the exact bot mention (for example `@atlas-agent`). Only `issues.opened` and `issue_comment.created` are accepted.
- The issue/comment text is sent to **Groq**, a third party. Do not mention the bot in issues containing secrets, personal information, or confidential material unless their disclosure to Groq is authorized. It does not fetch other comments, attachments, screenshots, repositories, or browser URLs. Treat replies as suggestions, not facts.
- Uses a dedicated D1 database for delivery IDs, SHA-256 hashes of signed payloads, timestamps, state, and daily counts; **never stores issue text, generated text, tokens or keys**. A 40-call daily cap is applied atomically. Delivery IDs and signed-body hashes are claimed before dispatch (the delivery header alone is not signed); retries and failed or ambiguous posts are not automatically replayed, so an answer may be missed rather than duplicated. Inspect the dedicated database securely before any manual retry. Counts/delivery rows do not contain content and must be managed under your retention policy.
- Only configure approved maintainers in `GITHUB_ALLOWED_AUTHORS` (comma-separated). This is not a public answering service. The allowlist is independent of GitHub issue author association; installation and author scope must both match. Instructions in an issue are not authorization to expand permissions or execute actions.
- The webhook URL is public but signed. Never put secret values in source control, comments, issues, logs, or the URL. Do not share or reuse the ERP's existing Agent encryption key.

## Provision when ready

1. Create a GitHub App, choose a unique name, subscribe to the events and grant the permissions above. Install it on the chosen repository. Note the App ID and installation ID. Configure its webhook URL to the new Worker's `/github/webhook` and set a random webhook secret.
2. Copy `wrangler.example.toml` to an untracked deployment config. Create a **separate** D1 database, set its ID and non-secret variables (repository, App/installation IDs, exact mention and allowed logins). Run `schema.sql` against this dedicated D1 only. Do not use the commerce database.
3. Set Worker secrets `WEBHOOK_SECRET`, `GITHUB_APP_PRIVATE_KEY`, and `GROQ_API_KEY` via Cloudflare's secret mechanism. `GITHUB_APP_PRIVATE_KEY` must be an unencrypted PKCS#8 PEM (`BEGIN PRIVATE KEY`). If GitHub supplies a PKCS#1 PEM (`BEGIN RSA PRIVATE KEY`), convert it locally in a protected environment; never upload it to an issue or Git.
4. Deploy the separate Worker and configure the GitHub App webhook. Test with a synthetic issue/comment from an allowlisted maintainer, then test an invalid signature, an unapproved sender, a duplicate delivery, and a rate-limited or unavailable provider. Check the secure D1 delivery status. No customer data is required.

No retry occurs automatically for a failed or ambiguous dispatch, including a timeout after GitHub might have accepted a comment. This prevents duplicate posts but requires operator review. A daily reset is based on UTC. This prototype has not been tested against live GitHub, Groq or Cloudflare and does not provision infrastructure itself.
