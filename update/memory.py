# Fracture / Jarvis memory service
# SQLite store + local sentence embeddings (all-MiniLM-L6-v2, ONNX, runs on the CPU in ~5 ms per sentence) + keyword (BM25) search.
# Talks to Fracture over stdin/stdout, one JSON object per line:  {"id": 1, "op": "search", "q": "...", "k": 6}
# ops: add, search, list, delete, update, stats, cleanup, ping
# Kinds: fact (about the person), preference, episode (a conversation exchange), summary (summarised older talk),
#        task (what a task did and how it went), lesson (what worked / didn't), self (Jarvis's own personality)
import sys, os, json, sqlite3, time, math, re, threading

BASE = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "TVHub")
DB = os.path.join(BASE, "memory.db")
MODEL_DIR = os.path.join(BASE, "memory-model")
os.makedirs(BASE, exist_ok=True)

STOP = set("a an the and or but if then so to of in on at for with from by is are was were be been being it its this that these those i me my you your he she they them we us our his her their do does did done have has had not no yes can could would should will just very really about into over than as what which who whom when where why how all any some there here up down out off again more most such only own same too s t don now get got go going".split())

def words(t):
    return [w for w in re.findall(r"[a-z0-9']+", (t or "").lower()) if w not in STOP and len(w) > 1]

# ---------------------------------------------------------------- embeddings (optional: keyword search works without)
emb_ready = False
_sess = None
_tok = None
_np = None

def _load_model():
    global emb_ready, _sess, _tok, _np
    try:
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer
        os.makedirs(MODEL_DIR, exist_ok=True)
        mp, tp = os.path.join(MODEL_DIR, "model.onnx"), os.path.join(MODEL_DIR, "tokenizer.json")
        if not (os.path.exists(mp) and os.path.exists(tp)):
            from huggingface_hub import hf_hub_download
            for f, dst in (("onnx/model.onnx", mp), ("tokenizer.json", tp)):
                p = hf_hub_download("sentence-transformers/all-MiniLM-L6-v2", f)
                import shutil; shutil.copyfile(p, dst)
        tok = Tokenizer.from_file(tp)
        tok.enable_truncation(max_length=128)
        tok.enable_padding(length=None)
        so = ort.SessionOptions(); so.intra_op_num_threads = 2; so.inter_op_num_threads = 1
        sess = ort.InferenceSession(mp, so, providers=["CPUExecutionProvider"])
        _np, _tok, _sess = np, tok, sess
        emb_ready = True
        log("embedding model ready")
        backfill()
    except Exception as e:
        log("embeddings unavailable (keyword search only): %r" % (e,))

def embed(texts):
    np = _np
    enc = _tok.encode_batch(list(texts))
    ids = np.array([e.ids for e in enc], dtype=np.int64)
    mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
    feeds = {"input_ids": ids, "attention_mask": mask}
    names = [i.name for i in _sess.get_inputs()]
    if "token_type_ids" in names: feeds["token_type_ids"] = np.zeros_like(ids)
    out = _sess.run(None, feeds)[0]                       # (batch, tokens, 384)
    m = mask[..., None].astype(np.float32)
    v = (out * m).sum(1) / np.clip(m.sum(1), 1e-9, None)  # mean pooling
    v = v / np.clip(np.linalg.norm(v, axis=1, keepdims=True), 1e-9, None)
    return v.astype(np.float32)

# ---------------------------------------------------------------- store
lock = threading.RLock()
con = sqlite3.connect(DB, check_same_thread=False)
con.execute("""CREATE TABLE IF NOT EXISTS mem(
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, text TEXT NOT NULL,
  created REAL NOT NULL, updated REAL NOT NULL, uses INTEGER NOT NULL DEFAULT 0, emb BLOB, active INTEGER NOT NULL DEFAULT 1)""")
con.execute("CREATE INDEX IF NOT EXISTS mem_kind ON mem(kind, active)")
con.commit()

def log(m):
    try:
        with open(os.path.join(BASE, "memory-log.txt"), "a", encoding="utf-8") as f: f.write(time.strftime("%Y-%m-%dT%H:%M:%S  ") + m + "\n")
    except Exception: pass

def backfill():
    with lock:
        rows = con.execute("SELECT id, text FROM mem WHERE emb IS NULL AND active=1").fetchall()
    for i in range(0, len(rows), 32):
        chunk = rows[i:i + 32]
        try: vs = embed([r[1] for r in chunk])
        except Exception as e: log("backfill: %r" % (e,)); return
        with lock:
            for (rid, _), v in zip(chunk, vs): con.execute("UPDATE mem SET emb=? WHERE id=?", (v.tobytes(), rid))
            con.commit()

def rows_of(kinds=None):
    with lock:
        if kinds:
            q = "SELECT id, kind, text, created, updated, uses, emb FROM mem WHERE active=1 AND kind IN (%s)" % ",".join("?" * len(kinds))
            return con.execute(q, kinds).fetchall()
        return con.execute("SELECT id, kind, text, created, updated, uses, emb FROM mem WHERE active=1").fetchall()

def similar(text, kinds, v=None):
    """best match among active memories of these kinds: (score, row)"""
    rs = rows_of(kinds)
    if not rs: return 0.0, None
    best, br = 0.0, None
    if v is not None:
        for r in rs:
            if r[6] is None: continue
            s = float((_np.frombuffer(r[6], dtype=_np.float32) * v).sum())
            if s > best: best, br = s, r
    else:
        a = set(words(text))
        for r in rs:
            b = set(words(r[2]))
            if not a or not b: continue
            s = len(a & b) / len(a | b)
            if s > best: best, br = s, r
    return best, br

def op_add(req):
    kind = req.get("kind", "fact"); text = " ".join((req.get("text") or "").split())
    if len(text) < 3: return {"ok": False, "error": "empty"}
    if re.search(r"(?i)password|passcode|\bpin\b|sk-ant|api[ _-]?key|credit card|card number|social security|\bssn\b", text):
        return {"ok": False, "error": "not stored: looks like a secret"}
    v = embed([text])[0] if emb_ready else None
    now = time.time()
    with lock:
        ex = con.execute("SELECT id FROM mem WHERE active=1 AND kind=? AND lower(text)=lower(?)", (kind, text)).fetchone()
        if ex:
            con.execute("UPDATE mem SET updated=? WHERE id=?", (now, ex[0])); con.commit()
            return {"ok": True, "status": "duplicate", "mid": ex[0]}
    if kind not in ("episode",):
        s, r = similar(text, [kind], v)
        dup_at = 0.93 if v is not None else 0.85
        near_at = 0.72 if v is not None else 0.5
        if r is not None and s >= dup_at:
            with lock: con.execute("UPDATE mem SET updated=? WHERE id=?", (now, r[0])); con.commit()
            return {"ok": True, "status": "duplicate", "mid": r[0], "match": r[2]}
        if r is not None and s >= near_at and kind in ("fact", "preference", "self") and not req.get("force"):
            return {"ok": True, "status": "similar", "mid": r[0], "match": r[2], "score": round(s, 3)}
    with lock:
        cur = con.execute("INSERT INTO mem(kind, text, created, updated, emb) VALUES(?,?,?,?,?)",
                          (kind, text, now, now, v.tobytes() if v is not None else None))
        con.commit()
        return {"ok": True, "status": "added", "mid": cur.lastrowid}

def op_search(req):
    q = req.get("q") or ""; k = int(req.get("k", 6)); kinds = req.get("kinds") or None
    rs = rows_of(kinds)
    if not rs or not q.strip(): return {"ok": True, "results": []}
    qw = words(q)
    # BM25 over this small corpus
    docs = [words(r[2]) for r in rs]
    N = len(docs); avg = sum(len(d) for d in docs) / max(1, N)
    df = {}
    for d in docs:
        for w in set(d): df[w] = df.get(w, 0) + 1
    bm = []
    for d in docs:
        tf = {}
        for w in d: tf[w] = tf.get(w, 0) + 1
        s = 0.0
        for w in qw:
            if w not in tf: continue
            idf = math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5))
            s += idf * tf[w] * 2.2 / (tf[w] + 1.2 * (0.25 + 0.75 * len(d) / max(1e-9, avg)))
        bm.append(s)
    mx = max(bm) or 1.0
    qv = embed([q])[0] if emb_ready else None
    now = time.time(); scored = []
    for r, b in zip(rs, bm):
        cos = float((_np.frombuffer(r[6], dtype=_np.float32) * qv).sum()) if (qv is not None and r[6] is not None) else 0.0
        rec = math.exp(-(now - r[4]) / (86400 * 30))
        score = (0.72 * cos + 0.28 * (b / mx)) if qv is not None else (b / mx)
        score += 0.04 * rec + (0.03 if r[1] in ("fact", "preference") else 0)
        scored.append((score, cos, r))
    scored.sort(key=lambda x: -x[0])
    floor = float(req.get("min", 0.3 if qv is not None else 0.15))
    out = []
    for score, cos, r in scored[:k]:
        if score < floor: continue
        out.append({"mid": r[0], "kind": r[1], "text": r[2], "score": round(score, 3), "when": time.strftime("%Y-%m-%d", time.localtime(r[3]))})
    if out:
        with lock:
            con.executemany("UPDATE mem SET uses=uses+1 WHERE id=?", [(o["mid"],) for o in out]); con.commit()
    return {"ok": True, "results": out, "semantic": qv is not None}

def op_list(req):
    kinds = req.get("kinds") or None; lim = int(req.get("limit", 50))
    rs = sorted(rows_of(kinds), key=lambda r: -r[4])[:lim]
    return {"ok": True, "results": [{"mid": r[0], "kind": r[1], "text": r[2], "when": time.strftime("%Y-%m-%d", time.localtime(r[3]))} for r in rs]}

def op_delete(req):
    with lock:
        if req.get("mid"):
            n = con.execute("UPDATE mem SET active=0 WHERE id=?", (int(req["mid"]),)).rowcount
        elif req.get("all_kind"):
            n = con.execute("UPDATE mem SET active=0 WHERE kind=?", (req["all_kind"],)).rowcount
        else:
            return {"ok": False, "error": "need mid"}
        con.commit()
    return {"ok": True, "deleted": n}

def op_update(req):
    text = " ".join((req.get("text") or "").split())
    v = embed([text])[0] if emb_ready else None
    with lock:
        n = con.execute("UPDATE mem SET text=?, updated=?, emb=? WHERE id=?", (text, time.time(), v.tobytes() if v is not None else None, int(req["mid"]))).rowcount
        con.commit()
    return {"ok": True, "updated": n}

def op_stats(req):
    with lock:
        rs = con.execute("SELECT kind, count(*) FROM mem WHERE active=1 GROUP BY kind").fetchall()
    return {"ok": True, "counts": {k: c for k, c in rs}, "semantic": emb_ready}

def op_cleanup(req):
    # episodes: keep the newest 3000 and anything used recently; inactive rows older than 30 days are removed for good
    now = time.time()
    with lock:
        con.execute("DELETE FROM mem WHERE active=0 AND updated < ?", (now - 30 * 86400,))
        ids = [r[0] for r in con.execute("SELECT id FROM mem WHERE kind='episode' AND active=1 ORDER BY updated DESC").fetchall()]
        old = ids[3000:]
        if old: con.executemany("UPDATE mem SET active=0 WHERE id=?", [(i,) for i in old])
        con.commit()
    return {"ok": True, "trimmed": len(old)}

OPS = {"add": op_add, "search": op_search, "list": op_list, "delete": op_delete, "update": op_update, "stats": op_stats, "cleanup": op_cleanup,
       "ping": lambda r: {"ok": True, "semantic": emb_ready}}

def main():
    if "--no-model" not in sys.argv:
        threading.Thread(target=_load_model, daemon=True).start()
    out = sys.stdout
    for line in sys.stdin:
        line = line.strip()
        if not line: continue
        try:
            req = json.loads(line)
            res = OPS[req.get("op", "ping")](req)
        except Exception as e:
            req = locals().get("req") or {}
            res = {"ok": False, "error": repr(e)}
        res["id"] = req.get("id") if isinstance(req, dict) else None
        out.write(json.dumps(res, ensure_ascii=False) + "\n"); out.flush()

if __name__ == "__main__":
    main()
