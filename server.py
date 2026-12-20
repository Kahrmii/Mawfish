"""Kleiner lokaler Server für den Portau-Berater.

Liefert die Dateien dieses Ordners unter http://localhost:8795 aus und leitet
Anfragen an /llm/... an LM Studio (http://localhost:1234/...) weiter. So muss in
LM Studio kein CORS eingeschaltet werden. Nur Python-Standardbibliothek.
"""
import http.server
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.error
import urllib.request

PORT = int(os.environ.get("PORTAU_PORT", "8795"))
LLM_BASE = os.environ.get("PORTAU_LLM", "http://localhost:1234")


STATS_FILE = os.environ.get("PORTAU_STATS", "stats.json")
DRAWS_FILE = os.environ.get("PORTAU_DRAWS", "draws.json")
# JSON-Listen, die die Seite dauerhaft im Projektordner speichert
DATA_FILES = {"/stats": STATS_FILE, "/draws": DRAWS_FILE}
# Warframes eigene Logdatei: das Kartenspiel („TauPoker“) protokolliert dort jeden Zug
EE_LOG = os.environ.get("PORTAU_EELOG", os.path.join(os.environ.get("LOCALAPPDATA", ""), "Warframe", "EE.log"))
TAU_LINE = re.compile(rb"Tau(?:Poker|Betting)\.lua: (?:Message: (?:In|Out): (?:SETTINGS|PLAY_CARD|EXCHANGE_CARD|DISCARD_CARD|"
                      rb"OPPONENT_CARD_HOVER|END_GAME|FORCE_END_GAME)|TauPoker: your turn is first|TauPoker: spawned \d+ slot hints)"
                      rb"|MatchResultTauPoker\.swf")


# Version der Log-Auswertung: die Seite meldet, wenn der Server älter ist als sie erwartet
EELOG_VERSION = 6   # 5: /overlay, 6: /frame
FRAMES_DIR = os.environ.get("PORTAU_FRAMES", os.path.join(os.path.dirname(os.path.abspath(__file__)), "frames"))


def frame_store(path, body):
    import base64
    with WRITE_LOCK:
        if path == "/frame":
            d = json.loads(body)
            img = d["img"]
            ext = "jpg" if img.startswith("data:image/jpeg") else "png"
            os.makedirs(FRAMES_DIR, exist_ok=True)
            name = time.strftime("%Y%m%d-%H%M%S") + "-%03d" % (int(time.time() * 1000) % 1000)
            with open(os.path.join(FRAMES_DIR, name + "." + ext), "wb") as f:
                f.write(base64.b64decode(img.split(",", 1)[1]))
            with open(os.path.join(FRAMES_DIR, name + ".json"), "w", encoding="utf-8") as f:
                json.dump(d.get("meta", {}), f, ensure_ascii=False)
        elif path == "/frame/clear" and os.path.isdir(FRAMES_DIR):
            for n in os.listdir(FRAMES_DIR):
                if n.endswith((".jpg", ".png", ".json")):
                    os.remove(os.path.join(FRAMES_DIR, n))
        files = os.listdir(FRAMES_DIR) if os.path.isdir(FRAMES_DIR) else []
        imgs = [n for n in files if n.endswith((".jpg", ".png"))]
        size = sum(os.path.getsize(os.path.join(FRAMES_DIR, n)) for n in files)
        return {"ok": True, "count": len(imgs), "mb": round(size / 1e6, 1)}


def read_eelog(since):
    """Neue Kartenspiel-Zeilen ab Byte-Position since. Nur vollständige Zeilen."""
    if not os.path.exists(EE_LOG):
        return {"exists": False, "offset": 0, "lines": []}
    size = os.path.getsize(EE_LOG)
    reset = since > size          # Warframe neu gestartet: Datei wurde neu angelegt
    if reset or since < 0:
        since = 0
    with open(EE_LOG, "rb") as f:
        f.seek(since)
        data = f.read(size - since)
    end = data.rfind(b"\n") + 1
    lines = [ln.rstrip(b"\r").decode("utf-8", "replace") for ln in data[:end].split(b"\n")
             if ln and TAU_LINE.search(ln) and b"card: nil" not in ln]
    return {"exists": True, "offset": since + end, "reset": reset, "lines": lines, "version": EELOG_VERSION}


# Debug-Overlay über dem Spielfenster: die Seite schickt die Erkennungsrahmen, overlay.py zeichnet sie
OVERLAY = {"on": False}
OVERLAY_PROC = None


def overlay_update(data):
    global OVERLAY, OVERLAY_PROC
    data["recv"] = time.time()
    OVERLAY = data
    running = OVERLAY_PROC is not None and OVERLAY_PROC.poll() is None
    if data.get("on") and not running:
        exe = sys.executable
        w = os.path.join(os.path.dirname(exe), "pythonw.exe")   # ohne Konsolenfenster
        OVERLAY_PROC = subprocess.Popen([w if os.path.exists(w) else exe,
                                         os.path.join(os.path.dirname(os.path.abspath(__file__)), "overlay.py"), str(PORT)])


# mehrere Anfragen gleichzeitig dürfen nicht dieselbe Datei schreiben (Windows verweigert das)
WRITE_LOCK = threading.Lock()


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/frame":
            self._send(200, json.dumps(frame_store("/frame/info", b"")).encode())
            return
        if self.path.startswith("/eelog"):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            try:
                since = int(q.get("since", ["0"])[0])
                wait = min(25.0, float(q.get("wait", ["0"])[0]))
            except ValueError:
                since, wait = 0, 0.0
            try:
                # Long Polling: Anfrage offen halten, bis neue Kartenspiel-Zeilen da sind (oder wait abläuft).
                # So kommt ein Zug sofort an, auch wenn der Browser Zeitgeber im Hintergrund drosselt.
                deadline = time.time() + wait
                out = read_eelog(since)
                while wait and not out["lines"] and not out.get("reset") and time.time() < deadline:
                    time.sleep(0.15)
                    if os.path.exists(EE_LOG) and os.path.getsize(EE_LOG) == out["offset"]:
                        continue
                    out = read_eelog(out["offset"])
            except OSError as e:
                out = {"exists": False, "offset": since, "lines": [], "error": str(e)}
            self._send(200, json.dumps(out).encode())
            return
        if self.path == "/favicon.ico":   # Browser fragt danach – kein Icon vorhanden, kein Fehler loggen
            self.send_response(204)
            self.end_headers()
            return
        if self.path == "/overlay":
            self._send(200, json.dumps(OVERLAY).encode())
            return
        if self.path in DATA_FILES:
            data = b"[]"
            if os.path.exists(DATA_FILES[self.path]):
                with open(DATA_FILES[self.path], "rb") as f:
                    data = f.read()
            self._send(200, data)
            return
        super().do_GET()

    def _send(self, status, data):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path in DATA_FILES:
            # Spielergebnisse bzw. Nachzieh-Protokoll (Winrate-Tracker) dauerhaft im Projektordner speichern
            body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
            try:
                games = json.loads(body)
                assert isinstance(games, list)
            except (ValueError, AssertionError):
                self._send(400, b'{"error": "list expected"}')
                return
            target = DATA_FILES[self.path]
            tmp = target + ".tmp"
            with WRITE_LOCK:
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(games, f, ensure_ascii=False, indent=1)
                os.replace(tmp, target)
            self._send(200, b'{"ok": true}')
            return
        if self.path in ("/frame", "/frame/clear"):
            # Trainingsbilder (vorübergehend): Bild + Erkennung + Log-Stand im Ordner frames/
            try:
                self._send(200, json.dumps(frame_store(self.path, self.rfile.read(int(self.headers.get("Content-Length", 0))))).encode())
            except (ValueError, OSError, KeyError) as e:
                self._send(400, json.dumps({"error": str(e)}).encode())
            return
        if self.path == "/overlay":
            try:
                overlay_update(json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)))))
                self._send(200, b'{"ok": true}')
            except (ValueError, OSError) as e:
                self._send(400, json.dumps({"error": str(e)}).encode())
            return
        if not self.path.startswith("/llm/"):
            self.send_error(404)
            return
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        req = urllib.request.Request(LLM_BASE + self.path[len("/llm"):], data=body,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                status, data = r.status, r.read()
        except urllib.error.HTTPError as e:
            status, data = e.code, e.read()
        except OSError as e:
            status, data = 502, f'{{"error": "LM Studio unreachable: {e}"}}'.encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        first = str(args[0]) if args else ""   # bei Fehlermeldungen ist args[0] ein HTTPStatus, kein Text
        if "/llm/" in first and "/eelog" not in first:
            super().log_message(fmt, *args)


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    print(f"Mawfish (Portau engine) running at http://localhost:{PORT}  (AI: {LLM_BASE})")
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
