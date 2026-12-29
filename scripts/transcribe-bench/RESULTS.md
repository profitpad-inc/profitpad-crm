# Speech models for call transcripts, compared (2026-12-28)

**Decided by the user, 2026-12-28: stay with Parakeet v3**, after listening to other models beside it. None was both faster and as accurate.

sherpa-onnx 2.0.4, the voice detector settings of `api/src/calling/speech.ts`, one thread, network blocked. Apple M2, not the x86 server: only the speed beside the current model means anything here, and it may differ on x86.

| Model (sherpa-onnx package) | Word errors, all | Real calls | Harper Valley | AppTek | Digits missed | Speed beside v3, CPU time (range) | Start | Peak memory | Download | Licence | Languages |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Parakeet TDT 0.6b v3 int8 (current) | 10.4% | 14.8 | 6.4 | 7.4 | 16 of 231 | 1 | 0.9 s | 1.5 to 1.7 GB | 672 MB as files | CC BY 4.0 | 25 European |
| Parakeet TDT 0.6b v2 int8 | 10.8% | 14.8 | 7.3 | 8.1 | 16 | 0.92 (0.87 to 0.94) | 1.0 s | 1.2 GB | 482 MB | CC BY 4.0 | English |
| Parakeet Redux int4 | 13.7% | 20.1 | 8.1 | 9.5 | 20 | 0.36 (one round) | 0.8 s | 1.0 GB | 182 MB | CC BY 4.0 | 25 European |
| **Parakeet TDT 110M int8** | 14.5% | 20.7 | 8.7 | 10.5 | 26 | **2.90 (2.75 to 3.08)** | 0.5 s | 0.65 GB | 108 MB | CC BY 4.0 | English |
| Parakeet CTC 110M int8 | 15.1% | 21.7 | 9.5 | 10.6 | 29 | 2.97 (2.19 to 3.03) | 0.5 s | 0.67 GB | 104 MB | CC BY 4.0 | English |
| FastConformer 114M transducer int8 | 17.2% | 23.4 | 15.0 | 11.8 | 35 | 2.74 (2.56 to 2.84) | 0.5 s | 0.70 GB | 108 MB | CC BY 4.0 | English |
| FastConformer 114M CTC int8 | 18.1% | 23.9 | 15.9 | 13.4 | 36 | not paired | 0.5 s | 0.68 GB | 104 MB | CC BY 4.0 | English |
| Whisper base.en int8 | 20.0% | 28.3 | 10.6 | 15.2 | 28 | not paired, slower than v3 | 0.3 s | 0.74 GB | 209 MB | Apache 2.0 | English |
| Moonshine base v2 | 20.1% | 27.5 | 18.6 | 13.4 | 30 | 2.32 (2.20 to 2.54) | 0.3 s | 0.57 GB | 111 MB | MIT (English models) | English |
| Canary 180M flash int8 | 23.8% | 20.1 | 10.0 | 31.9 | 16 | not paired, slower than v3 | 1.0 s | 0.73 GB | 154 MB | CC BY 4.0 | en, de, es, fr |

- Parakeet 110M beside v3: 2.90 at 1 thread, 2.40 at 2, 1.81 at 4 (CPU time).
- v3 on a 7.9 minute call, wall time: about 24 s at 1 thread, 14 s at 2, 10 to 11 s at 4. Its CPU time grows: about 24, 27, 38 s. Parakeet 110M: 8 to 9, 6, 6 s.
- One program start a call instead of two saved v3 3.6 s of 27.3 s.
- 95% range of the difference from v3 (whole calls drawn again): v2 -0.6 to +1.3 points, 110M TDT +2.9 to +5.4.

## Audio

44 tracks, 95 minutes, 8,859 reference words, a fixed random sample (seed in `prep.py`).

- **Real**: two phone calls between relatives or partners, 20 minutes, US, both people on one track: SBC028 and SBC052, two 5 minute parts of each. [Santa Barbara Corpus of Spoken American English](https://www.linguistics.ucsb.edu/research/santa-barbara-corpus-spoken-american-english), CC BY-ND 3.0 US.
- **Role-played**: 14 bank calls recorded at 8 kHz, a track each, whole calls (IDs below). [Gridspace-Stanford Harper Valley](https://github.com/cricketclub/gridspace-stanford-harper-valley), CC BY 4.0.
- **Role-played**: 4 minutes each of 6 call-centre calls (2 Canadian, 4 US), a track each, passed through 8 kHz mu-law (IDs below). [AppTek Call-Center Dialogues](https://huggingface.co/datasets/apptek-com/apptek_callcenter_dialogues), CC BY-SA 4.0.

Harper Valley calls: `feb82e86eb764d7f`, `2d14ea3d234346bb`, `160200fdf7aa42c2`, `d39ad80a611241c5`, `86bed3d02b2d4ddb`, `2a4cd03815db469a`, `513ae451d439478d`, `6625925a3bcd409a`, `988e8d3c83f9431f`, `5c102312175e4084`, `20c62bcac4e34009`, `ee8c44fffee3428d`, `5614cbe304874883`, `ecbc3d17d459474c`.

AppTek calls: `en_CA_Health_1588706`, `en_CA_Travel_1590630`, `en_US_General_Entertainment_1587340`, `en_US_General_Hospitality_1587185`, `en_US_Southern_Aviation_1593139`, `en_US_Aave_Telecom_1591819`.

## Where the models come from

The files are sherpa-onnx's [asr-models release](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models), named in `getmodels.sh`. The publishers, where the licences were read:

- [Parakeet TDT 0.6b v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), [v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2), [Parakeet 110M, both versions](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m), [FastConformer, both versions](https://huggingface.co/nvidia/stt_en_fastconformer_hybrid_large_pc), [Canary 180M flash](https://huggingface.co/nvidia/canary-180m-flash)
- [Parakeet Redux](https://huggingface.co/moondream/parakeet-redux), [Whisper base.en](https://huggingface.co/openai/whisper-base.en), [Moonshine](https://github.com/moonshine-ai/moonshine/blob/main/LICENSE)

## Again

`getmodels.sh` (in a `scripts` folder of the work folder), download the audio (see `prep.py` for the folders), `prep.py`, `run.py` for each model, `score.py`, `speed.py`. `score.py` needs `numpy` and `whisper-normalizer`.

The models, audio and raw output are kept in `local/`, which git ignores. Never commit that folder.
