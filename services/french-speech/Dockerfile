# Separate project: French speech for Atlas Agent. Runs on any CPU host; it is
# deliberately not part of the Atlas Worker bundle.
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends espeak-ng curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir piper-tts==1.7.0

WORKDIR /app
COPY package.json server.mjs ./
RUN useradd --system --uid 10001 --create-home speech && mkdir -p /data/voices && chown -R speech /data /app
USER speech
ENV PORT=8080 PIPER_MODEL_DIR=/data/voices
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD curl -fsS http://127.0.0.1:8080/health || exit 1
CMD ["node", "server.mjs"]
