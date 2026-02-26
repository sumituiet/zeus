FROM node:20-bookworm

# Install system deps
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake git wget curl ca-certificates \
    ffmpeg \
    python3 \
    && rm -rf /var/lib/apt/lists/*

# -- whisper.cpp --
RUN git clone --depth 1 https://github.com/ggerganov/whisper.cpp.git /opt/whisper.cpp \
    && cd /opt/whisper.cpp \
    && cmake -B build \
    && cmake --build build --config Release -j$(nproc) \
    && cp build/bin/whisper-cli /usr/local/bin/whisper-cli \
    && find build -name "libwhisper.so*" -exec cp -d {} /usr/local/lib/ \; \
    && find build -name "libggml*.so*" -exec cp -d {} /usr/local/lib/ \; \
    && ldconfig \
    && rm -rf /opt/whisper.cpp

# -- piper TTS --
RUN ARCH=$(dpkg --print-architecture) && \
    if [ "$ARCH" = "amd64" ]; then \
      PIPER_URL="https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz"; \
    elif [ "$ARCH" = "arm64" ]; then \
      PIPER_URL="https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_aarch64.tar.gz"; \
    else \
      echo "Unsupported arch: $ARCH" && exit 1; \
    fi && \
    wget -qO /tmp/piper.tar.gz "$PIPER_URL" && \
    tar xzf /tmp/piper.tar.gz -C /opt && \
    ln -s /opt/piper/piper /usr/local/bin/piper && \
    rm /tmp/piper.tar.gz

# Create data & model dirs
RUN mkdir -p /data /models/whisper /models/piper

# -- App setup --
WORKDIR /app

COPY package.json ./
RUN npm install --include=dev

COPY . .
RUN npx next build

ENV OLLAMA_HOST=http://ollama:11434
ENV WHISPER_MODEL_PATH=/models/whisper/ggml-base.en.bin
ENV PIPER_VOICE_PATH=/models/piper/en_US-lessac-medium.onnx
ENV PIPER_VOICE_JSON=/models/piper/en_US-lessac-medium.onnx.json
ENV DB_PATH=/data/app.db
ENV PORT=3000
ENV NODE_ENV=production

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD curl -f http://localhost:3000/ || exit 1

CMD ["sh", "-c", "node scripts/startup.mjs && npx next start"]
