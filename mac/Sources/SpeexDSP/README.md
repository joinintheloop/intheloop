SpeexDSP 1.2.1 (https://github.com/xiph/speexdsp, tag SpeexDSP-1.2.1), vendored unmodified
except for the build files: only the acoustic echo canceller (`mdf.c`) and the preprocessor that
suppresses residual echo (`preprocess.c`), with their FFT. BSD-3-Clause, see COPYING. Used by
`Voice.swift` when Apple's voice processing can't run on the current devices (ADR-014).
