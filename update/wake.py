# Fracture - "Jarvis" wake word (openWakeWord, runs on this PC only, nothing is sent anywhere).
# Prints WAKE when it hears the phrase. Fracture then listens for the command.
# Commands on stdin: pause | resume | quit
import sys, threading, time, os, wave, collections
import numpy as np
import sounddevice as sd
# (the old "hey jarvis" sound model isn't needed any more: every sentence is checked by the speech engine,
#  so this starts in about a second and uses almost no CPU)
model = None

# who's talking: Jarvis only calls you by name when it knows your voice
voiceid = None      # voice recognition is switched off (Jarvis answers everyone the same)
LAST = os.path.join(os.environ.get("LOCALAPPDATA", "."), "TVHub", "last-voice.npy")
CLIPS = os.path.join(os.environ.get("LOCALAPPDATA", "."), "TVHub", "vtest")

paused = [False]
def ctl():
    for line in sys.stdin:
        c = line.strip().lower()
        if c.startswith("learn ") and voiceid is not None:
            try:
                n = voiceid.learn(line.strip()[6:].strip(), np.load(LAST))
                print("LEARNED %s %d" % (line.strip()[6:].strip(), n), flush=True)
            except Exception as e:
                print("ERR learn " + str(e), flush=True)
        elif c.startswith("forget") and voiceid is not None:
            voiceid.forget(line.strip()[7:].strip() or None); print("FORGOT", flush=True)
        elif c == "pause": paused[0] = True
        elif c == "resume": paused[0] = False
        elif c == "quit": break
    paused[0] = None
threading.Thread(target=ctl, daemon=True).start()

# prefer the HyperX SoloCast (or whatever mic name Fracture passes), else the default mic
want = (sys.argv[1] if len(sys.argv) > 1 else "SoloCast").lower()
dev = None
try:
    # Windows can list the same mic twice after a USB blip ("Microphone (HyperX SoloCast)" and "Microphone (2- HyperX SoloCast)"):
    # one of them is dead and only gives silence - take the one that actually hears something
    cands = [i for i, d in enumerate(sd.query_devices()) if d["max_input_channels"] > 0 and want in d["name"].lower() and d["hostapi"] == 0]
    for i in cands:
        try:
            with sd.InputStream(samplerate=16000, channels=1, dtype="int16", blocksize=1280, device=i) as t:
                got = 0.0
                for _ in range(6):
                    fr, _ = t.read(1280); got += float(np.abs(np.frombuffer(fr, dtype=np.int16)).sum())
            if got > 0: dev = i; break
        except Exception:
            continue
    if dev is None and cands: dev = cands[0]
except Exception:
    pass
print("READY " + (sd.query_devices(dev)["name"] if dev is not None else "default mic"), flush=True)
# the chosen mic wasn't there (a USB blip, a mic unplugged for a moment): listen on the default one for now, but quit after
# a minute so Fracture starts this again - and picks the real mic as soon as it's back
if dev is None and len(sys.argv) > 1:
    def _back_to_real_mic():
        time.sleep(60)
        print("INFO the chosen mic wasn't there - restarting to look for it again", flush=True)
        os._exit(3)
    threading.Thread(target=_back_to_real_mic, daemon=True).start()

# ---- what the PC itself is playing (WASAPI loopback): a sentence whose loudness rises and falls exactly like the PC's
# own sound is the video / song, not the person. Printed as ECHO 0..1 after each sentence (Fracture ignores high ones).
import math
LB = collections.deque(maxlen=4000)          # (time, rms) of the PC's sound, ~80 ms chunks, last few minutes
lb_name = [""]
def loopback():
    try:
        import pyaudiowpatch as pa
    except Exception:
        print("INFO no loopback (PyAudioWPatch missing)", flush=True); return
    while paused[0] is not None:
        a = None; stv = None
        try:
            a = pa.PyAudio()
            w = a.get_host_api_info_by_type(pa.paWASAPI)
            out = a.get_device_info_by_index(w["defaultOutputDevice"])
            dv = out
            if not out.get("isLoopbackDevice"):
                dv = None
                for x in a.get_loopback_device_info_generator():
                    if out["name"] in x["name"]: dv = x; break
            if dv is None: raise Exception("no loopback for " + out["name"])
            ch = max(1, int(dv["maxInputChannels"])); rate = int(dv["defaultSampleRate"]); n = int(rate * 0.04)
            def cb(data, frames, ti, status):
                try:
                    b = np.frombuffer(data, dtype=np.int16).astype(np.float32)
                    LB.append((time.monotonic(), float(np.sqrt(np.mean(b * b))) if b.size else 0.0))
                except Exception: pass
                return (None, pa.paContinue)
            stv = a.open(format=pa.paInt16, channels=ch, rate=rate, input=True, input_device_index=dv["index"], frames_per_buffer=n, stream_callback=cb)
            if lb_name[0] != out["name"]: lb_name[0] = out["name"]; print("INFO loopback on " + out["name"], flush=True)
            t = time.time()
            while paused[0] is not None and time.time() - t < 20: time.sleep(0.5)     # re-check the default speakers every 20 s
        except Exception as e:
            print("INFO loopback: " + str(e)[:120], flush=True); time.sleep(10)
        finally:
            try:
                if stv: stv.stop_stream(); stv.close()
            except Exception: pass
            try:
                if a: a.terminate()
            except Exception: pass
threading.Thread(target=loopback, daemon=True).start()

def lb_at(t, win=0.08):
    """the PC's loudness around time t (0 = silent: loopback sends nothing while nothing plays)"""
    v = [r for (ts, r) in list(LB)[-600:] if t - win <= ts < t]
    return max(v) if v else 0.0

def echo_score(times, mics):
    """0..1: how closely the mic's loudness follows the PC's sound (best delay 0-400 ms)"""
    try:
        m = np.log1p(np.array(mics, dtype=np.float64))
        if m.size < 5 or m.std() < 1e-6: return 0.0
        best = 0.0
        for lag in [i * 0.04 for i in range(11)]:
            l = np.array([lb_at(t - lag) for t in times], dtype=np.float64)
            if np.mean(l > 30.0) < 0.5: continue          # the PC was mostly silent: can't be its sound
            l = np.log1p(l)
            if l.std() < 1e-6: continue
            c = float(np.corrcoef(m, l)[0, 1])
            if c == c and c > best: best = c
        return best
    except Exception:
        return 0.0

# Every sentence you say is cut out (speech, then a short pause) and handed to Fracture, which runs it through the
# GPU speech engine (~0.1 s): if it starts with "Jarvis", the rest runs straight away - "Jarvis, open YouTube" in one breath.
CHECK = os.path.join(os.environ.get("LOCALAPPDATA", "."), "TVHub", "wake-check.wav")
pre = collections.deque(maxlen=6)            # 0.48 s before you start talking
noise = 60.0
cur = []; said = 0; still = 0; best = 0.0; talking = False; t0 = 0.0
ftimes = collections.deque(maxlen=6); curt = []
bgq = collections.deque(maxlen=50)           # loudness of the last ~4 s before a sentence (music / TV in the room)
bg_at_start = 0.0
last_end = 0.0; last_med = 0.0
with sd.InputStream(samplerate=16000, channels=1, dtype="int16", blocksize=1280, device=dev) as st:
    while paused[0] is not None:
        frame, _ = st.read(1280)
        tnow = time.monotonic()
        if paused[0]:
            cur = []; talking = False; continue
        buf = np.frombuffer(frame, dtype=np.int16).copy()
        rms = float(np.sqrt(np.mean(buf.astype(np.float32) ** 2)))
        loud = rms > max(noise * 2.2, 55.0)      # sensitive enough for across the room
        if not talking:
            pre.append(buf); ftimes.append(tnow); bgq.append(rms)
            if not loud: noise = noise * 0.97 + rms * 0.03
            if loud:
                said += 1
                if said >= 2:                      # two loud frames in a row: someone's talking
                    talking = True; cur = list(pre); curt = list(ftimes); still = 0; t0 = time.time(); best = 0.0
                    bl = list(bgq)[:-8]
                    bg_at_start = float(np.median(bl)) if len(bl) >= 6 else 0.0
                    if time.monotonic() - last_end < 3.0: bg_at_start = max(bg_at_start, last_med)   # sound that never stopped (music): the last "sentence" was the background
            else:
                said = 0
            continue
        cur.append(buf); curt.append(tnow)
        if loud: still = 0; said += 1
        else: still += 1
        long_ = time.time() - t0 > 15.0
        if still >= 13 or long_:                   # ~1 s of quiet: the sentence is over (room for a short pause)
            talking = False; said = 0
            n = len(cur) - still
            if 3 <= n:                             # at least ~0.25 s of speech (a quick "stop" counts)
                try:
                    with wave.open(CHECK + ".tmp", "wb") as w:
                        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
                        clip = np.concatenate(cur).astype(np.float32)
                        pk = float(np.max(np.abs(clip))) or 1.0
                        clip = np.clip(clip * min(8.0, 26000.0 / pk), -32767, 32767).astype(np.int16)
                        w.writeframes(clip.tobytes())
                    os.replace(CHECK + ".tmp", CHECK)
                    mr = [float(np.sqrt(np.mean(c.astype(np.float32) ** 2))) for c in cur[:n]]
                    ec = echo_score(curt[:n], mr)
                    # LIFT: how far the sentence stands above the sound that was already in the room (a person talking over
                    # the TV stands out; the TV's own song/dialogue is the same loudness as before) - dB
                    lvl = float(np.percentile(mr, 75)) if mr else 0.0
                    last_end = time.monotonic(); last_med = float(np.median(mr)) if mr else 0.0
                    lift = 20.0 * math.log10(max(lvl, 1.0) / max(bg_at_start, noise, 1.0))
                    print((("WAKE %.2f" if best > 0.5 else "UTTER %.2f") % best) + (" ECHO %.2f LIFT %.1f BG %.0f DUR %.1f" % (ec, lift, bg_at_start, n * 0.08)), flush=True)
                except Exception as e:
                    print("ERR " + str(e), flush=True)
            cur = []; curt = []; pre.clear(); ftimes.clear()
