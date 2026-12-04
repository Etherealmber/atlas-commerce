# French speech service

A separate project for French Agent replies. The Atlas Worker calls it through
`SPEECH_SELFHOST_URL`; the browser never sees its address or token.

## Why it is separate

R2 stores the Piper voice files but cannot run them. Piper needs a CPU process,
so it gets its own small container instead of the Worker bundle.

- Runtime: [Piper](https://github.com/OHF-Voice/piper1-gpl) (`piper-tts`, GPL-3.0).
- Voices: `fr_FR-siwis-medium`, `fr_FR-upmc-medium`, `fr_FR-tom-medium`.
  Each voice has its own licence: review its `MODEL_CARD` before production use.
- Audio stays on this host until it is returned; the Worker relays it and does
  not store or log it.

## Upload voice files to R2

The service pulls a voice the first time it is used, then caches it on disk.
With the R2 S3 API (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
`R2_BUCKET`), upload both files of each voice under `french-speech/`:

```bash
base=https://huggingface.co/rhasspy/piper-voices/resolve/main/fr/fr_FR
for voice in siwis:fr_FR-siwis-medium upmc:fr_FR-upmc-medium tom:fr_FR-tom-medium; do
  dir=${voice%%:*}; name=${voice##*:}; quality=${name##*-}
  curl -fL "$base/$dir/$quality/$name.onnx" | npx wrangler r2 object put "$R2_BUCKET/french-speech/$name.onnx" --pipe
  curl -fL "$base/$dir/$quality/$name.onnx.json" | npx wrangler r2 object put "$R2_BUCKET/french-speech/$name.onnx.json" --pipe
done
```

Alternatively bake the two files into the image at `PIPER_MODEL_DIR` and leave
R2 unset: cached files are used first, and R2 is only consulted on a miss.

## Run it

```bash
docker build -t atlas-french-speech services/french-speech
docker run -d --restart unless-stopped -p 8080:8080 \
  -e SPEECH_SERVICE_TOKEN="$(openssl rand -hex 32)" \
  -e R2_ACCOUNT_ID=... -e R2_ACCESS_KEY_ID=... -e R2_SECRET_ACCESS_KEY=... -e R2_BUCKET=... \
  -v french-voices:/data/voices atlas-french-speech
```

Put it behind HTTPS (Cloudflare Tunnel, a reverse proxy, or a private network)
and do not expose it publicly without the token.

In the Atlas Worker:

```bash
npx wrangler secret put SPEECH_SELFHOST_URL   # https://speech.example.com/synthesize
npx wrangler secret put SPEECH_SELFHOST_TOKEN # same value as SPEECH_SERVICE_TOKEN
```

Until both secrets exist, the French speaker button stays disabled and no
French audio is requested.

## Limits

- `POST /synthesize` `{ "text": "...", "voice": "fr_FR-siwis-medium", "language": "fr" }`
  returns WAV; text is capped at 400 characters and the voice must be allowlisted.
- Bearer token compared in constant time; per-client limit of 12 requests/minute.
- `GET /health` is unauthenticated and returns no version or configuration.
- The Worker additionally enforces its own per-account and daily character
  budgets and caps a French reply at four chunks (1,600 characters).
