# Agent and document model settings

Owner/admin users can check and explicitly save separate Groq models for Atlas Agent, identity-document extraction, and purchase-invoice extraction. Settings are stored server-side in D1 `app_config`; the Groq credential remains a Worker secret. Existing installations without saved settings continue using Qwen 3.8 for all three.

The settings page checks Groq's authenticated models list on opening and when requested. An absent model is reported as unavailable to this account, not definitively retired: account entitlements and temporary failures can affect access. A failed check reports an unknown status, never silently switches the model, and blocks saving until a fresh check succeeds. Groq may announce a future shutdown while still returning a model as active; consult its deprecation notices. There is no background monitoring or automatic migration.

The provider list establishes availability only, not input modalities, tool support, pricing, quality, or quota safety. Atlas therefore offers a small, explicitly reviewed compatibility list; new Groq models require an application update before selection. Qwen 3.8 supports image input and Agent tools. GPT-OSS 20B and 120B are text-only Agent options; Agent requests with images are rejected clearly rather than silently routed elsewhere. Currently the reviewed OCR list contains Qwen only, so the two document settings are independent but do not yet offer alternative OCR models. Changing models can change costs, output quality, and provider limits; check Groq's current pricing and account settings before saving. Document results remain suggestions requiring user review.

The existing quota estimator is a beta approximation, not a provider-enforced hard token bound. Its text envelope estimate now covers the two approved GPT-OSS models as well; the provider's actual token usage is settled as before. No new model or capability is inferred from arbitrary provider IDs.

Groq documentation: https://console.groq.com/docs/models and https://console.groq.com/docs/deprecations.
