"""Debug-Overlay für den Portau-Berater.

Legt ein durchsichtiges, durchklickbares Fenster genau über Warframes Spielfläche und zeichnet die
Erkennungsrahmen ein, die die Berater-Seite an den Server schickt (GET /overlay). Wird vom Server
gestartet, sobald das Overlay in der Seite eingeschaltet ist, und beendet sich, wenn es ausgeschaltet wird
oder der Server weg ist. Nur Python-Standardbibliothek (tkinter + ctypes), nur Windows.
"""
import ctypes
import ctypes.wintypes as wt
import json
import os
import sys
import time
import tkinter as tk
import urllib.request

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8795
URL = f"http://127.0.0.1:{PORT}/overlay"
REF_W, REF_H = 2000, 843          # Bezugsgröße der Erkennung (vision.js)
TITLE = os.environ.get("PORTAU_OVERLAY_TITLE", "Warframe")   # Fenstertitel des Spiels (zum Testen änderbar)
KEY = "#ff00fe"                   # diese Farbe wird durchsichtig
STALE = 8.0                       # Sekunden ohne neue Erkennung: Rahmen ausblenden

user32 = ctypes.windll.user32
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)   # echte Bildschirmpixel, sonst verrutscht alles bei Skalierung
except (AttributeError, OSError):
    user32.SetProcessDPIAware()

GWL_EXSTYLE = -20
WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE = 0x80000, 0x20, 0x80, 0x8000000


def game_rect():
    """Spielfläche (Client-Bereich) des Warframe-Fensters in Bildschirmkoordinaten, sonst None."""
    hwnd = user32.FindWindowW(None, TITLE)
    if not hwnd or user32.IsIconic(hwnd) or not user32.IsWindowVisible(hwnd):
        return None
    r = wt.RECT()
    user32.GetClientRect(hwnd, ctypes.byref(r))
    p = wt.POINT(0, 0)
    user32.ClientToScreen(hwnd, ctypes.byref(p))
    if r.right < 200 or r.bottom < 100:
        return None
    return hwnd, p.x, p.y, r.right, r.bottom


def own_hwnd(root):
    return user32.GetParent(root.winfo_id()) or root.winfo_id()


class Overlay:
    def __init__(self):
        self.root = tk.Tk()
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)
        self.root.attributes("-transparentcolor", KEY)
        self.root.configure(bg=KEY)
        self.cv = tk.Canvas(self.root, bg=KEY, highlightthickness=0)
        self.cv.pack(fill="both", expand=True)
        self.root.geometry("1x1+0+0")
        self.root.update_idletasks()
        h = own_hwnd(self.root)
        style = user32.GetWindowLongW(h, GWL_EXSTYLE)
        user32.SetWindowLongW(h, GWL_EXSTYLE, style | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)
        user32.ShowWindow(h, 0)   # erst zeigen, wenn Warframe vorne ist
        self.data, self.geo, self.drawn, self.fails, self.visible = {}, None, None, 0, False
        self.tick()

    def fetch(self):
        try:
            with urllib.request.urlopen(URL, timeout=1) as r:
                self.data = json.loads(r.read())
            self.fails = 0
        except (OSError, ValueError):
            self.fails += 1

    def tick(self):
        self.fetch()
        if self.fails > 15 or (self.fails == 0 and not self.data.get("on")):
            self.root.destroy()          # ausgeschaltet oder Server beendet
            return
        g = game_rect()
        # nur über dem Spiel zeigen, wenn Warframe vorne ist (nicht über anderen Programmen)
        show = g is not None and user32.GetForegroundWindow() == g[0]
        if show != self.visible:
            # Ein-/Ausblenden direkt über Windows OHNE Aktivieren: Tk-deiconify holt sich den Fokus –
            # dann bekommt Warframe keine Maus/Tastatur mehr
            user32.ShowWindow(own_hwnd(self.root), 4 if show else 0)   # SW_SHOWNOACTIVATE / SW_HIDE
            self.visible = show
        if show:
            geo = f"{g[3]}x{g[4]}+{g[1]}+{g[2]}"
            if geo != self.geo:
                self.root.geometry(geo)
                self.geo = geo
                self.drawn = None
            # Position direkt über Windows setzen (Tk übernimmt sie bei rahmenlosen Fenstern nicht zuverlässig)
            user32.SetWindowPos(own_hwnd(self.root), -1, g[1], g[2], g[3], g[4], 0x10 | 0x200)   # HWND_TOPMOST, NOACTIVATE, NOOWNERZORDER
            key = (geo, self.data.get("t"), time.time() - self.data.get("recv", 0) > STALE)
            if key != self.drawn:
                self.draw(g[3], g[4], key[2])
                self.drawn = key
        self.root.after(250, self.tick)

    def draw(self, w, h, stale):
        cv = self.cv
        cv.delete("all")
        kx, ky = w / REF_W, h / REF_H
        fs = max(10, round(h / 70))   # Schriftgröße passend zur Fensterhöhe
        if not stale:
            for it in self.data.get("items", []):
                x0, y0, x1, y1 = it["x0"] * kx, it["y0"] * ky, it["x1"] * kx, it["y1"] * ky
                cv.create_rectangle(x0, y0, x1, y1, outline=it.get("color", "#4cb782"), width=it.get("width", 2))
                if it.get("label") and it.get("hl"):
                    # empfohlener Zug: Schild oben über dem Rahmen, schwarz auf orange
                    t = cv.create_text((x0 + x1) / 2, y0 - 4, text=it["label"], anchor="s", fill="#111111",
                                       font=("Segoe UI", fs + 1, "bold"))
                    bx = cv.bbox(t)
                    bg = cv.create_rectangle(bx[0] - 6, bx[1] - 2, bx[2] + 6, bx[3] + 2, fill=it.get("color", "#ff9f1a"), outline="")
                    cv.tag_lower(bg, t)
                elif it.get("label"):
                    t = cv.create_text(x0 + 4, y1 - 3, text=it["label"], anchor="sw", fill="#ffffff",
                                       font=("Segoe UI", fs, "bold"))
                    bx = cv.bbox(t)
                    bg = cv.create_rectangle(bx[0] - 3, bx[1] - 1, bx[2] + 3, bx[3] + 1, fill="#111111", outline="")
                    cv.tag_lower(bg, t)
        lines = [self.data.get("text", "")] if not stale else ["Portau overlay – waiting for recognition…"]
        if not stale and self.data.get("status"):
            lines.append(self.data["status"])
        msg = "\n".join(l for l in lines if l)
        if msg:
            t = cv.create_text(w / 2, 8, text=msg, anchor="n", fill="#ffd27a", justify="center",
                               font=("Segoe UI", fs + 2, "bold"))
            bx = cv.bbox(t)
            bg = cv.create_rectangle(bx[0] - 10, bx[1] - 4, bx[2] + 10, bx[3] + 4, fill="#111111", outline="#d9a441")
            cv.tag_lower(bg, t)


if __name__ == "__main__":
    Overlay().root.mainloop()
