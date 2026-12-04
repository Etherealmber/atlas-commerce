# Atlas Agent French speech (Piper)

The image contains Piper 1.7.0 and the French `fr_FR-siwis-medium` voice. Wrangler binds one Cloudflare Container to a private Durable Object in the Atlas Worker. Only the authenticated Agent speech endpoint calls that object; demo accounts are denied. Authenticated Agent users can call the endpoint directly with their own text; reply provenance is not enforced. There is no public container route, shared token, R2 credential, runtime download, or translation. The container runs without internet and sleeps after 60 seconds of inactivity. Voice and audio are not logged or stored.

Building the image downloads a pinned and SHA-256-checked voice model from the Piper voices repository; this requires network access at **build time**. R2 is not necessary and cannot execute Piper. Piper is GPL-3.0; SIWIS is CC BY 4.0. Retain attribution and review the upstream model card and licences before distributing the image: https://huggingface.co/rhasspy/piper-voices/tree/main/fr/fr_FR/siwis/medium.

Cloudflare Containers requires the **Workers Paid plan** and may incur usage charges. Its deployment requires Docker and an account enabled for Containers; no extra speech secrets are needed. Set account spending limits, review the charges and deployment prerequisites before deploying. Image builds and live inference have not been verified in the sandbox.
