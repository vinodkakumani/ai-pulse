"""Voiceover for the demo video, with Kokoro-82M (open-weights neural TTS) via kokoro-onnx.

    python3 -m venv .venv && .venv/bin/pip install kokoro-onnx soundfile
    # model files (Apache-2.0): github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
    node scripts/demo-video/record.mjs --lines /tmp/lines.json
    .venv/bin/python scripts/demo-video/narrate.py /tmp/lines.json /tmp/voice --model kokoro-v1.0.onnx --voices voices-v1.0.bin
    node scripts/demo-video/record.mjs --voice /tmp/voice

Writes <out>/<id>.wav per line and <out>/durations.json ({id: milliseconds}), which record.mjs
uses to hold each scene until its line has been spoken.
"""

import argparse
import json
import os
import re

import soundfile as sf
from kokoro_onnx import Kokoro

# Spelled the way they should be said.
SAY = {r"\barXiv\b": "archive", r"\bAPI\b": "A P I", r"\bA\.M\.": "A M", r"\bP\.M\.": "P M"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("lines")
    ap.add_argument("out")
    ap.add_argument("--model", default="kokoro-v1.0.onnx")
    ap.add_argument("--voices", default="voices-v1.0.bin")
    ap.add_argument("--voice", default="af_heart")
    ap.add_argument("--speed", type=float, default=1.05)
    a = ap.parse_args()

    lines = json.load(open(a.lines))
    os.makedirs(a.out, exist_ok=True)
    tts = Kokoro(a.model, a.voices)
    durations = {}
    for key, text in lines.items():
        for pat, rep in SAY.items():
            text = re.sub(pat, rep, text)
        audio, sr = tts.create(text, voice=a.voice, speed=a.speed, lang="en-us")
        sf.write(os.path.join(a.out, f"{key}.wav"), audio, sr)
        durations[key] = round(len(audio) / sr * 1000)
        print(f"{key:8} {durations[key] / 1000:5.1f}s  {text}")
    json.dump(durations, open(os.path.join(a.out, "durations.json"), "w"), indent=2)
    print(f"total {sum(durations.values()) / 1000:.1f}s")


if __name__ == "__main__":
    main()
