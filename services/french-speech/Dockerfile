FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir piper-tts==1.7.0
WORKDIR /app
# Build-time only; the running container has no Internet access. SIWIS is CC BY 4.0.
RUN mkdir -p /app/voices \
    && base="https://huggingface.co/rhasspy/piper-voices/resolve/0ca208afc2a2ee102b1e961e72e0a7e4907be3d0/fr/fr_FR/siwis/medium/fr_FR-siwis-medium.onnx" \
    && curl -fsSL "$base" -o /app/voices/fr_FR-siwis-medium.onnx \
    && echo "b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef  /app/voices/fr_FR-siwis-medium.onnx" | sha256sum -c - \
    && curl -fsSL "$base.json" -o /app/voices/fr_FR-siwis-medium.onnx.json
COPY server.py /app/server.py
RUN useradd --system --uid 10001 speech
USER speech
ENV PORT=8080 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
EXPOSE 8080
CMD ["python", "-u", "/app/server.py"]
