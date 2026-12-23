# Fracture - Govee lights over Bluetooth.
# Fracture starts this and sends one command per line on stdin:
#   on | off | color R G B | bright 0-100 | quit
# It keeps the Bluetooth connection open (plus Govee's keep-alive) so changes are instant.
import asyncio, sys, threading, queue
from bleak import BleakClient, BleakScanner

ADDR = sys.argv[1] if len(sys.argv) > 1 else ""
CHAR = "00010203-0405-0607-0809-0a0b0c0d2b11"
q = queue.Queue()
nonlocal_dev = [None]
CH = [CHAR]
warned = [False]
CH_LOGGED = [False]

def pkt(*b):
    p = list(b) + [0] * (19 - len(b))
    x = 0
    for v in p: x ^= v
    return bytes(p + [x])

def build(line):
    a = line.split()
    if not a: return []
    c = a[0].lower()
    if c == "on": return [pkt(0x33, 0x01, 0x01)]
    if c == "off": return [pkt(0x33, 0x01, 0x00)]
    if c == "bright" and len(a) > 1:
        v = max(1, min(100, int(float(a[1]))))
        return [pkt(0x33, 0x04, v)]
    if c == "color" and len(a) > 3:
        r, g, b = [max(0, min(255, int(float(x)))) for x in a[1:4]]
        # RGBIC strips (H619x) take the segment form; older strips take the simple ones
        return [pkt(0x33, 0x05, 0x15, 0x01, r, g, b, 0, 0, 0, 0, 0, 0xFF, 0x7F),
                pkt(0x33, 0x05, 0x02, r, g, b),
                pkt(0x33, 0x05, 0x0D, r, g, b)]
    return []

def reader():
    for line in sys.stdin:
        q.put(line.strip())
    q.put("quit")

async def main():
    global ADDR
    threading.Thread(target=reader, daemon=True).start()
    client = None
    last = 0
    while True:
        try:
            if (client is None or not client.is_connected) and ADDR:
                if client is not None: print("INFO link dropped - reconnecting", flush=True)
                try:
                    if client is not None: await client.disconnect()
                except Exception: pass
                client = None
                # known light: connect straight to it, a few quick tries (a full Bluetooth scan first takes 15-60 s)
                for attempt in range(4):
                    try:
                        c2 = BleakClient(ADDR)
                        await asyncio.wait_for(c2.connect(timeout=6.0), 7.0)
                        if c2.is_connected and any(ch.uuid.lower() == CHAR for sv in c2.services for ch in sv.characteristics):
                            client = c2; CH[0] = CHAR
                            print("INFO reconnected fast", flush=True); break
                        try: await c2.disconnect()
                        except Exception: pass
                    except Exception:
                        pass
                    await asyncio.sleep(0.7)
            if client is None or not client.is_connected:
                dev = None
                found = asyncio.Event()
                def seen(d, adv):
                    nonlocal_dev[0] = d if (ADDR and d.address.upper() == ADDR.upper()) or (adv.local_name or d.name or "").startswith(("GBK_", "ihoment_", "Govee_")) else nonlocal_dev[0]
                    if nonlocal_dev[0] is not None: found.set()
                nonlocal_dev[0] = None
                async with BleakScanner(detection_callback=seen):
                    try: await asyncio.wait_for(found.wait(), 25.0)
                    except asyncio.TimeoutError: pass
                dev = nonlocal_dev[0]
                if dev is None:
                    if not warned[0]: print("ERR light not advertising yet (the Govee app on a phone may be holding it) - will keep trying", flush=True); warned[0] = True
                    await asyncio.sleep(5); continue
                ADDR = dev.address
                client = BleakClient(dev)
                await client.connect(timeout=20.0)
                if not CH_LOGGED[0]: print("OK connected " + ADDR, flush=True)
                warned[0] = False
                # find the control channel (older strips: ...2b11; newer firmware may differ)
                chosen = None; listing = []
                for sv in client.services:
                    for ch in sv.characteristics:
                        listing.append(sv.uuid[4:8] + "/" + ch.uuid + "[" + ",".join(ch.properties) + "]")
                        if ch.uuid.lower() == CHAR: chosen = ch.uuid
                if chosen is None:
                    # never guess: other channels on these strips include firmware update (TI OAD ffc0) - reconnect until the control channel shows
                    print("INFO control channel not listed yet, reconnecting", flush=True)
                    await client.disconnect(); client = None; await asyncio.sleep(1); continue
                if not warned[0] and not CH_LOGGED[0]: print("INFO control channel ready", flush=True); CH_LOGGED[0] = True
                CH[0] = CHAR
            try:
                line = q.get(timeout=0.1)
            except queue.Empty:
                line = None
            if line is not None and line != "quit" and not q.empty():
                # several waiting (e.g. while it was connecting): keep only the latest power / color / brightness
                pend = [line]
                while not q.empty(): pend.append(q.get())
                if "quit" in pend: line = "quit"
                else:
                    latest = {}
                    for x in pend:
                        k = x.split()[0] if x.split() else ""
                        if k in ("on", "off"): k = "power"
                        if k == "flash": k = "flash"
                        if k: latest[k] = x
                    order = [latest[k] for k in ("power", "color", "bright", "flash") if k in latest]
                    for x in order[1:]: q.put(x)
                    line = order[0] if order else None
            if line == "quit":
                break
            if line == "flash":
                for i in range(4):
                    await client.write_gatt_char(CH[0], pkt(0x33, 0x01, 0x00), response=False); await asyncio.sleep(0.35)
                    await client.write_gatt_char(CH[0], pkt(0x33, 0x01, 0x01), response=False); await asyncio.sleep(0.35)
                print("OK flash", flush=True); line = None
            if line:
                for p in build(line):
                    await client.write_gatt_char(CH[0], p, response=False)
                    await asyncio.sleep(0.05)
                print("OK " + line, flush=True)
            now = asyncio.get_event_loop().time()
            if now - last > 1.0:
                last = now
                await client.write_gatt_char(CH[0], pkt(0xAA, 0x01), response=False)   # keep-alive
            await asyncio.sleep(0.02)
        except Exception as e:
            print("ERR " + str(e).replace("\n", " "), flush=True)
            try:
                if client: await client.disconnect()
            except Exception:
                pass
            client = None
            await asyncio.sleep(2)
    try:
        if client: await client.disconnect()
    except Exception:
        pass

asyncio.run(main())
