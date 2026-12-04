# Catalog name suggestions

Category and unit name suggestions use MyMemory's public GET API, one missing target language at a time. No API key, account, or payment card is required. Suggestions are optional and must be reviewed before saving; existing names are never overwritten. A failure leaves completed suggestions and manual entry available.

MyMemory documents a free allowance of **5,000 characters per day anonymously**, or **50,000 characters per day** when a valid contact email is supplied using `de`. Each request is limited to **500 UTF-8 bytes**. The application further limits names to 80 characters. The Worker sends the entered label once for each missing target; both translations count toward the provider's quota. Provider limits may be shared by traffic using the Worker's outgoing IP, and are not guaranteed availability. The per-isolate application rate limit is an additional best-effort protection, not a global quota guarantee. No quota-bypassing retries are performed.

Optionally configure `MYMEMORY_CONTACT_EMAIL` as a Worker variable or secret to request the higher free allowance; it must be an address at which MyMemory can reach the operator. No MyMemory API key is needed for public suggestions; keys are for private translation memories and do not themselves grant the email allowance. Do not send credentials to users or commit them. MyMemory receives the entered label and language pair (and the optional contact email); see its terms and privacy provisions before translating sensitive text.

Provider documentation: https://mymemory.translated.net/doc/usagelimits.php and https://mymemory.translated.net/doc/spec.php. Terms: https://mymemory.translated.net/terms-and-conditions.
