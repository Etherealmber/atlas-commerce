# Atlas Commerce 0.9.5 beta — release preparation

Planned publication: **1 December 2026** (UTC). This is a target, not a release or automatic deployment. The development build identifies itself as `0.9.5-beta`; the published release notes and visible release cap remain at 0.9.4 until an actual release is approved. Do not present the planned date as a completed publication.

Before publishing, review the production deployment workflow and pending app-wide D1 migrations; confirm backups and rollback; verify configuration, Agent storage, quota safety, attachments, retention, export/deletion and supported clients. Strict quota SQL and selectors remain disabled pending a provider-enforced total-token bound and fenced, drained old writers. Fake tests and a short live Groq request are useful checks but do not establish those guarantees or prove production readiness.
