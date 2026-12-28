#!/bin/bash
cd "$(dirname "$0")/../models"
B=https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models
for m in nemo-parakeet_tdt_ctc_110m-en-36000-int8 nemo-parakeet_tdt_transducer_110m-en-36000-int8 nemo-fast-conformer-ctc-en-24500-int8 nemo-fast-conformer-transducer-en-24500-int8 nemo-canary-180m-flash-en-es-de-fr-int8 moonshine-base-en-quantized-2026-02-27 whisper-base.en whisper-small.en nemo-parakeet-tdt-0.6b-redux-int4 nemo-parakeet-tdt-0.6b-redux-int2 nemo-parakeet-tdt-0.6b-v2-int8; do
  mkdir -p $m && curl -fsSL --retry 3 -o $m.tar.bz2 $B/sherpa-onnx-$m.tar.bz2 && shasum -a 256 $m.tar.bz2 && tar -xjf $m.tar.bz2 -C $m --strip-components=1 || echo FAIL $m
done
mkdir -p vosk && curl -fsSL -o vosk.zip $B/vosk-model-en-us-0.22-lgraph-onnx-int8.zip && unzip -q vosk.zip -d vosk; echo DONE
