#!/usr/bin/python3
"""Makes a recorded phone call for the load test, each side on its own track at 8 kHz as Twilio keeps it (a Mac's voices; needs ffmpeg).

  /usr/bin/python3 make_call.py call.mp3 20   # about 20 minutes, the longest call the test cuts from it
"""
import os, subprocess, sys, tempfile, wave

LINES = ["Hi, this is Mike, thanks for taking my call. Do you have a few minutes to go over the proposal?", "Sure, I have it open. I had two questions about the price and the delivery date.",
         "Of course. The price covers the setup, the training and the first year of support.", "Okay. And if we order in March, when would everything be installed?",
         "Usually about four weeks after the order. We book the crew as soon as you sign.", "That could work. I need to check with our finance team before the end of the month.",
         "No problem. I can send a short summary by email so you can pass it on.", "Please do, and copy Sarah on it. She looks after the contracts here.",
         "Will do. Is there anything else that would keep this from going ahead?", "Only the timing. We have a site visit next Tuesday and I want to see it first."]
out, minutes = sys.argv[1], float(sys.argv[2])
with tempfile.TemporaryDirectory() as d:
    parts = []
    for i, line in enumerate(LINES):
        a, w = f'{d}/{i}.aiff', f'{d}/{i}.wav'
        subprocess.run(['say', '-v', ('Daniel', 'Samantha')[i % 2], '-o', a, line], check=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', a, '-ar', '8000', '-ac', '1', '-c:a', 'pcm_s16le', w], check=True)
        with wave.open(w) as f:
            parts.append(f.readframes(f.getnframes()))
    pause, total, sides, i = b'\0\0' * 4000, int(minutes * 60 * 8000 * 2), [b'', b''], 0
    while len(sides[0]) < total:
        p = parts[i % len(parts)] + pause
        sides[i % 2] += p
        sides[1 - i % 2] += b'\0' * len(p)
        i += 1
    for n, s in enumerate(sides):
        with wave.open(f'{d}/side{n}.wav', 'wb') as f:
            f.setnchannels(1); f.setsampwidth(2); f.setframerate(8000); f.writeframes(s)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{d}/side0.wav', '-i', f'{d}/side1.wav', '-filter_complex', 'amerge=inputs=2', '-ac', '2', '-b:a', '32k', out], check=True)
print(out, os.path.getsize(out), 'bytes')
