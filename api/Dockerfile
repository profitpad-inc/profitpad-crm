# CRM API image (ghcr.io/profitpad-inc/profitpad-crm-api), published by
# .github/workflows/images.yml and run by deploy/install/docker-compose.yml.

# sherpa-onnx turns recorded calls into text (src/calling/speech.ts). Its
# program is made for Debian, so it comes with the C library it needs, in a
# folder of its own; the model is downloaded when an admin turns it on.
FROM debian:trixie-slim AS stt
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 ca-certificates curl libstdc++6
ARG TARGETARCH
RUN set -eu; v=2.0.4; case "$TARGETARCH" in \
    amd64) f=linux-x64-shared-no-tts; h=cfcec5d93bf52bd3d4653fe766a6cf6018ca2986563a4245617b9353c1eb1327 ;; \
    arm64) f=linux-aarch64-shared-cpu; h=e17a7c8a8871863f7d6ea5521d33b1ac9700dbf5ee131772834fbe17a1eced4e ;; \
    *) echo "no speech program for $TARGETARCH"; exit 1 ;; esac; \
  curl -fsSL --retry 5 -o /e.tar.bz2 "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$v/sherpa-onnx-v$v-$f.tar.bz2"; \
  echo "$h  /e.tar.bz2" | sha256sum -c -; \
  mkdir -p /x /opt/stt/lib; tar -xjf /e.tar.bz2 -C /x --strip-components=1; \
  cp /x/bin/sherpa-onnx-vad-with-offline-asr /opt/stt/transcribe; cp /x/lib/libonnxruntime.so* /opt/stt/lib/; \
  LD_LIBRARY_PATH=/opt/stt/lib ldd /opt/stt/transcribe | awk '$3 ~ /^\// { print $3 } $1 ~ /ld-linux/ { print $1 }' \
    | grep -v '^/opt' | sort -u | xargs -I{} cp -L {} /opt/stt/lib/; \
  mv /opt/stt/lib/ld-linux* /opt/stt/ld.so

FROM node:24-alpine
# Tesseract reads business cards for the card scanner (src/card-scan.ts)
RUN apk add --no-cache tesseract-ocr tesseract-ocr-data-eng
# ImageMagick turns HEIC and WebP pictures from text messages into JPEG
# (src/image-convert.ts). The second line stops the build if a kind is missing.
RUN apk add --no-cache imagemagick imagemagick-heic imagemagick-webp imagemagick-jpeg \
  && for f in 'HEIC\*\? .* r' 'WEBP\*\? .* r' 'JPEG\*\? .* rw'; do magick -list format | grep -q "$f" || { echo "ImageMagick cannot use: $f"; exit 1; }; done
WORKDIR /app
# ffmpeg turns a phone's voice notes (AMR, 3GPP) into MP3 (src/audio-convert.ts),
# and videos in texts (3GPP, QuickTime) into MP4 (src/video-convert.ts)
RUN apk add --no-cache ffmpeg \
  && ffmpeg -hide_banner -decoders | grep -q ' amrnb ' && ffmpeg -hide_banner -decoders | grep -q ' amrwb ' && ffmpeg -hide_banner -encoders | grep -q ' libmp3lame ' \
  && ffmpeg -hide_banner -decoders | grep -q ' h263 ' && ffmpeg -hide_banner -decoders | grep -q ' hevc ' && ffmpeg -hide_banner -encoders | grep -q ' libx264 '
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY tsconfig.json compile.mjs ./
COPY src ./src
# niche packages (src/packages.ts)
COPY packages ./packages
# to JavaScript here, not at every start; then started once without a database,
# which stops the build if a file it reads is missing (src/start-check.ts). What
# Node compiles then is kept for the next start; one it cannot use it ignores.
ENV NODE_COMPILE_CACHE=/app/.compile-cache
RUN node compile.mjs && LOG_LEVEL=silent node src/server.js --check
# the speech program, checked by starting it
COPY --from=stt /opt/stt /opt/stt
RUN /opt/stt/ld.so --library-path /opt/stt/lib /opt/stt/transcribe --help 2>&1 | grep -q silero-vad-model
# stored files (FILES_DIR); a fresh named volume takes this folder's owner
# (and the speech model, MODELS_DIR, and update requests, src/update.ts, the same way)
RUN mkdir -p /data/files /data/models /data/update && chown node:node /data/files /data/models /data/update
# the release (src/version.ts); set by the publish workflow. PCRM_RELEASE is
# what the code reads: .env sets PCRM_VERSION to the release to follow, "latest".
# Last, so a new version does not rebuild the layers above.
ARG PCRM_VERSION=dev
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 PCRM_VERSION=$PCRM_VERSION PCRM_RELEASE=$PCRM_VERSION
EXPOSE 3100
USER node
CMD ["node", "src/server.js"]
