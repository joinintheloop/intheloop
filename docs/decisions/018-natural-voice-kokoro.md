# 018: Claude's voice is Kokoro, running on the Mac

- **Status:** accepted
- **Date:** 2026-10-29

## Context
The owner found the macOS voices robotic ("the audio is bad … anything opensource I can use?"). Apple's Premium voices are better but need a manual download in System Settings, and still sound flat. A meeting product lives or dies on how the other side sounds.

## Options
1. **Apple voices only,** with a guide to downloading Premium ones (what onboarding did).
2. **A cloud voice API.** Excellent quality, but per-use cost, an account, and the person's words leave the Mac.
3. **Kokoro-82M** (Apache-2.0), an open model that runs locally through `kokoro-js` (ONNX).

## What was measured (owner's Mac, Apple Silicon)
- **The owner listened** to Heart, Michael, Emma and the Mac voice, and picked **Heart**.
- **Speed by setting:**

  | Setting | First sentence | "Got it." |
  |---|---|---|
  | q8 (compressed) | 1.8 s | 0.7 s |
  | fp32 | 1.0 s | 0.6 s |
  | **fp16** | **0.9 s** | **0.4 s** |

  All warm, after the model loaded. fp16 is about a 160 MB one-time download.
- **A native meeting:** Claude spoke through the app's own audio engine, and the smoke test passed 7/7.

## Choice
Option 3.
- **Voice:** Heart is the default. Michael, Emma and the Mac voice are options, in setup and on the screen before each meeting (`voice.claude`).
- **Where it runs:** the service makes audio sentence by sentence (a long first sentence is split at its first comma) and makes the next part while the current one plays.
- **How it plays:** the native shell plays it through the same `AVAudioPlayerNode` as system speech (the shell message `play`, 16-bit PCM), so echo gating and interrupting work unchanged (ADR-014). Without the native shell it plays through `afplay`.
- **Before it's ready:** the model downloads to `~/Library/Application Support/In the Loop/models` and loads in the background when the app starts. Until then, the Mac voice speaks.
- **Faces:** each voice has a soft-clay portrait, drawn by Codex. They appear in the voice picker, and the chosen one is Claude's tile in meetings. The owner picked this style from five.

## Why
- Natural speech at no per-use cost, with nothing leaving the Mac.
- Talking over Claude keeps working, because the audio goes through the same engine as before.

## Not done yet
- **Licence:** `kokoro-js`'s pronunciation step (`phonemizer`, labelled Apache-2.0) bundles eSpeak NG, which upstream is GPL-3.0. Fine for development. Before a public release, confirm whether it can ship in an MIT app, or replace it.
- **The packaged app** doesn't include Kokoro yet (onnxruntime-node and transformers stay external in `package-mac.sh`), so packaged builds speak with the Mac voice until it's bundled. That's about 350 MB unpruned; it needs pruning to the two Mac architectures.
- **Intel speed** hasn't been measured.
