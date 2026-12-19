// Portau-Bilderkennung: liest Brett, eigene Hand und Gegnerhand aus einem Screenshot.
// Alle Koordinaten beziehen sich auf ein auf 2000 × 843 skaliertes Bild (21:9).
(function () {
  "use strict";
  const REF_W = 2000, REF_H = 843;
  const J = 14;
  const GRID_W = 8, GRID_H = 10;
  const STORE_KEY = "portau-templates-v3";   // v3: v2 konnte durch eine fehlerhafte Log-Korrektur falsche Vorlagen enthalten

  const GEOM = {
    board: s => ({ cx: 370 + 104.9 * (s - 1), cy: 406, hw: 50, hh: 55 }),
    opp: i => ({ cx: [818, 940, 1064, 1186][i], cy: 228, hw: 46, hh: 48 }),
    my: i => ({ cx: [806, 936, 1063, 1191][i], cy: 688, hw: 60, hh: 95 }),
  };

  // ---------- Pixel-Klassen ----------
  // Pixelklassen. k = Helligkeitsausgleich je Karte (Papierweiß wird auf PAPER_REF normiert),
  // damit Leuchten, Animationen und Videokompression die Merkmale nicht verschieben.
  const PAPER_REF = 192;   // typisches Papierweiß der Karten in normalen Spielbildern
  const GLYPH_REF = 200;   // typische Helligkeit der weißen Feldziffern auf dem Brett
  function makeImg(imageData) {
    const d = imageData.data, W = imageData.width;
    const at = (x, y) => (y * W + x) * 4;
    let k = 1;
    const px = (x, y) => { const i = at(x, y);
      return [Math.min(255, d[i] * k), Math.min(255, d[i + 1] * k), Math.min(255, d[i + 2] * k)]; };
    return {
      W, H: imageData.height, data: d,
      setNorm(v) { k = v; },
      // 95. Perzentil der Mindestkanal-Helligkeit im Fenster (für weiße Schrift)
      brightest(box) {
        const vals = [];
        for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
          const i = at(x, y); vals.push(Math.min(d[i], d[i + 1], d[i + 2]));
        }
        vals.sort((a, b) => a - b);
        return vals[Math.floor(vals.length * 0.97)] || 0;
      },
      // Papierweiß einer Karte: 90. Perzentil der Helligkeit heller, wenig bunter Pixel
      paperLevel(box) {
        const vals = [];
        for (let y = box.y0; y < box.y1; y += 2) for (let x = box.x0; x < box.x1; x += 2) {
          const i = at(x, y), mn = Math.min(d[i], d[i + 1], d[i + 2]), mx = Math.max(d[i], d[i + 1], d[i + 2]);
          if (mx - mn < 60 && mn > 110) vals.push(mn);
        }
        if (vals.length < 20) return PAPER_REF;
        vals.sort((a, b) => a - b);
        return vals[Math.floor(vals.length * 0.9)];
      },
      paper(x, y) { const [r, g, b] = px(x, y);
        const mn = Math.min(r, g, b), mx = Math.max(r, g, b); return mn > 150 && mx - mn < 60; },
      darkInk(x, y) { const [r, g, b] = px(x, y);
        const mn = Math.min(r, g, b), mx = Math.max(r, g, b); return 255 - mn > 90 && mx - mn < 70; },
      colorInk(x, y) { const [r, g, b] = px(x, y);
        const mn = Math.min(r, g, b), mx = Math.max(r, g, b); return mx - mn >= 70 && 255 - mn > 70; },
      anyInk(x, y) { const [r, g, b] = px(x, y);
        return 255 - Math.min(r, g, b) > 80; },
      glyphWhite(x, y) { const [r, g, b] = px(x, y);
        const mn = Math.min(r, g, b), mx = Math.max(r, g, b); return mn > 185 && mx - mn < 50; },
    };
  }

  // Dichteraster einer Maske innerhalb eines Rechtecks
  function grid(img, test, x0, y0, x1, y1) {
    const g = new Array(GRID_W * GRID_H).fill(0), n = new Array(GRID_W * GRID_H).fill(0);
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const gx = Math.min(GRID_W - 1, Math.floor((x - x0) / w * GRID_W));
      const gy = Math.min(GRID_H - 1, Math.floor((y - y0) / h * GRID_H));
      const k = gy * GRID_W + gx; n[k]++; if (test(x, y)) g[k]++;
    }
    return g.map((v, k) => n[k] ? +(v / n[k]).toFixed(3) : 0);
  }

  // Umriss der weißen Karte im Suchfenster (Zeilen-/Spaltenprofil)
  function cardBox(img, g) {
    const x0 = Math.round(g.cx - g.hw), x1 = Math.round(g.cx + g.hw);
    const y0 = Math.round(g.cy - g.hh), y1 = Math.round(g.cy + g.hh);
    const cols = new Array(x1 - x0).fill(0), rows = new Array(y1 - y0).fill(0);
    let count = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (img.paper(x, y)) {
      cols[x - x0]++; rows[y - y0]++; count++;
    }
    const frac = count / ((x1 - x0) * (y1 - y0));
    const span = (arr, off) => {
      const mx = Math.max(...arr), th = mx * 0.2;
      let a = 0, b = arr.length - 1;
      while (a < b && arr[a] < th) a++;
      while (b > a && arr[b] < th) b--;
      return [off + a, off + b + 1];
    };
    const [bx0, bx1] = span(cols, x0), [by0, by1] = span(rows, y0);
    return { frac, x0: bx0, x1: bx1, y0: by0, y1: by1, win: { x0, y0, x1, y1 } };
  }

  // Handkarten frei im Handbereich suchen: Nach einem Tausch rücken die Karten zusammen und die neue
  // Karte liegt mit Abstand daneben – feste Plätze treffen dann zwei halbe Karten.
  // Weiße Kartenspalten zu Gruppen zusammenfassen; eine Gruppe aus n sich überlappenden Karten ist
  // etwa CARD_W + (n−1)·PITCH breit. Ergebnis: Kartenmitten von links nach rechts.
  const HAND_SEG = { my: { cardW: 138, pitch: 127 }, opp: { cardW: 82, pitch: 123 } };
  function findHandCards(img, key) {
    const g0 = GEOM[key](0), g3 = GEOM[key](3), P = HAND_SEG[key];
    const y0 = Math.round(g0.cy - g0.hh * 0.6), y1 = Math.round(g0.cy + g0.hh * 0.6);
    const xa = Math.round(g0.cx - 2 * g0.hw - 20), xb = Math.round(g3.cx + 2 * g3.hw + 20);
    const th = (y1 - y0) * 0.06, runs = [];
    let start = -1, lastOn = -1;
    for (let x = xa; x <= xb; x++) {
      let c = 0;
      if (x < xb) for (let y = y0; y < y1; y++) if (img.paper(x, y)) c++;
      if (c > th) { if (start < 0) start = x; lastOn = x; }
      else if (start >= 0 && x - lastOn > 10) {   // Lücken bis 10 px (Bildkarten-Mitte) überbrücken
        if (lastOn + 1 - start > 25) runs.push([start, lastOn + 1]);
        start = -1;
      }
    }
    const cards = [];
    runs.forEach(([a, b], ri) => {
      const w = b - a, k = Math.max(1, Math.round((w - P.cardW) / P.pitch) + 1);
      const step = k > 1 ? (w - P.cardW) / (k - 1) : 0;
      for (let i = 0; i < k; i++) {
        const cx = k > 1 ? a + P.cardW / 2 + i * step : (a + b) / 2;
        // liegt die Karte (fast) an ihrem üblichen Platz, genau diesen nehmen – so bleibt der Ausschnitt
        // von Bild zu Bild gleich und gelernte Vorlagen treffen wie bisher
        let fx = cx;
        for (let j = 0; j < 4; j++) if (Math.abs(GEOM[key](j).cx - cx) <= 18) fx = GEOM[key](j).cx;
        // gap: Karte liegt hinter einer Lücke – so legt das Spiel frisch eingetauschte Karten ab
        cards.push({ cx: fx, cy: g0.cy, hw: g0.hw, hh: g0.hh, gap: key === "my" && ri > 0 });
      }
    });
    return cards.slice(0, 4);
  }

  // ---------- Eck-Erkennung: Rangzeichen oben links ----------
  // Das Rangzeichen (A, 2 … 10, J, Q, K bzw. „JOKER“ senkrecht) sieht bei allen Farben gleich aus und ist
  // viel eindeutiger als das ganze Kartenbild. U = Höhe des Rangzeichens, S = Kartenbreite (Bezugsbild).
  const CORNER_U = { my: 23.5, opp: 12.5, board: 13 };
  const CORNER_S = { my: 138, opp: 82, board: 100 };
  const CG = 10;   // Raster CG × CG über ein U × U großes Fenster ab der linken oberen Ecke des Zeichens
  function cornerRegion(pos, cx, top) {
    const s = CORNER_S[pos];
    return pos === "board"
      ? { x0: Math.round(cx - 0.62 * s), x1: Math.round(cx - 0.05 * s), y0: Math.round(top - 12), y1: Math.round(top + 0.6 * s) }
      : { x0: Math.round(cx - 0.58 * s), x1: Math.round(cx - 0.12 * s), y0: Math.round(top - 12), y1: Math.round(top + 0.8 * s) };
  }
  function theilSen(pts) {   // robuste Gerade y = m·x + c (Ausreißer wie randnahe Zeichen stören nicht)
    if (pts.length < 4) return null;
    const sl = [];
    for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++)
      if (pts[b][0] !== pts[a][0]) sl.push((pts[b][1] - pts[a][1]) / (pts[b][0] - pts[a][0]));
    sl.sort((u, v) => u - v); const m = sl[sl.length >> 1] || 0;
    const ic = pts.map(p => p[1] - m * p[0]).sort((u, v) => u - v);
    return { m, c: ic[ic.length >> 1] };
  }
  function rankFeature(img, pos, cx, top, P) {
    const R = cornerRegion(pos, cx, top), U = CORNER_U[pos];
    R.x0 = Math.max(0, R.x0); R.y0 = Math.max(0, R.y0); R.x1 = Math.min(img.W, R.x1); R.y1 = Math.min(img.H, R.y1);
    const d = img.data, W = img.W, w = R.x1 - R.x0, h = R.y1 - R.y0;
    if (w < 10 || h < 10) return null;
    const pap = new Uint8Array(w * h), dk = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = ((R.y0 + y) * W + R.x0 + x) * 4, mn = Math.min(d[i], d[i + 1], d[i + 2]), mx = Math.max(d[i], d[i + 1], d[i + 2]);
      pap[y * w + x] = mn >= P - 35 && mx - mn < 45 ? 1 : 0;
      dk[y * w + x] = Math.min(1, Math.max(0, (P - 20 - mn) / 90, (mx - mn - 25) / 90));   // Schrift: dunkel oder farbig
    }
    // linke Kartenkante als Gerade: je Zeile der erste Übergang dunkel → Papier (links kann Papier der
    // Nachbarkarte liegen, getrennt durch eine dunkle Fuge). Brettkarten sind geschert, daher schräg.
    const lp = [];
    for (let y = 0; y < h; y++) for (let x = 1; x < w - 2; x++)
      if (!pap[y * w + x - 1] && pap[y * w + x] && pap[y * w + x + 1] && pap[y * w + x + 2]) { lp.push([y, x]); break; }
    const L = theilSen(lp), m = L ? L.m : 0, c0 = L ? L.c : 0;
    // u = Abstand zur Kante in der Zeile – so wird das Zeichen auch auf gescherten Karten aufrecht abgetastet
    const at = (u, y) => {
      if (u < 0.5) return 0;
      const x = Math.round(m * y + c0 + u), yy = Math.round(y);
      return x >= 0 && x < w && yy >= 0 && yy < h ? dk[yy * w + x] : 0;
    };
    const isPap = (u, y) => { const x = Math.round(m * y + c0 + u); return x >= 0 && x < w && pap[y * w + x]; };
    let gy0 = -1;
    for (let y = 0; y < h && gy0 < 0; y++) {
      let sum = 0, pp = 0, n = 0;
      for (let u = 1; u < 1.3 * U; u++) { sum += at(u, y); pp += isPap(u, y) ? 1 : 0; n++; }
      if (pp / n >= 0.4 && sum > 1.2) gy0 = y;   // nur Zeilen auf der Karte (darüber dunkler Hintergrund)
    }
    if (gy0 < 0 || gy0 + U > h + 2) return null;
    let gx0 = -1;
    for (let u = 1; u < 1.3 * U && gx0 < 0; u++) {
      let sum = 0; for (let y = gy0; y < gy0 + U; y++) sum += at(u, y);
      if (sum > 1.2) gx0 = u;
    }
    if (gx0 < 0) return null;
    const grid = new Array(CG * CG).fill(0), cnt = new Array(CG * CG).fill(0);
    for (let y = gy0; y < gy0 + U; y += 0.5) for (let u = gx0; u < gx0 + U; u += 0.5) {
      const k = Math.min(CG - 1, ((y - gy0) / U * CG) | 0) * CG + Math.min(CG - 1, ((u - gx0) / U * CG) | 0);
      cnt[k]++; grid[k] += at(u, y);
    }
    const v = grid.map((s, k) => cnt[k] ? s / cnt[k] : 0);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    const cc = v.map(x => x - mean), nrm = Math.sqrt(cc.reduce((a, b) => a + b * b, 0)) || 1;
    // Joker: unter dem J stehen weitere Buchstaben (O K E R) bis weit nach unten, beim Buben nur ein
    // Farbsymbol. Anteil der Zeilen mit Schrift im schmalen Streifen 1.6–2.6 Zeichenhöhen darunter.
    let low = 0, lowN = 0;
    for (let y = gy0 + 1.6 * U; y < Math.min(h, gy0 + 2.6 * U); y++) {
      let sum = 0; for (let u = gx0; u < gx0 + 0.5 * U; u++) sum += at(u, y);
      lowN++; if (sum > 0.8) low++;
    }
    return { grid: cc.map(x => +(x / nrm).toFixed(4)), low: lowN ? +(low / lowN).toFixed(2) : 0, ink: +mean.toFixed(3) };
  }
  // Abstand zweier Eckzeichen: 1 − Korrelation, ±1 Rasterzelle Verschiebung erlaubt
  function cornerDist(a, b) {
    let best = -1e9;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      let s = 0;
      for (let y = 0; y < CG; y++) {
        const yy = y + dy; if (yy < 0 || yy >= CG) continue;
        for (let x = 0; x < CG; x++) { const xx = x + dx; if (xx >= 0 && xx < CG) s += a.grid[y * CG + x] * b.grid[yy * CG + xx]; }
      }
      if (s > best) best = s;
    }
    return 1 - best;
  }
  const CORNER_KEY = "portau-corner-v1";
  let cornerLearned = [];
  try { cornerLearned = JSON.parse(localStorage.getItem(CORNER_KEY) || "[]"); } catch (e) { cornerLearned = []; }
  const cornerBuiltin = window.PORTAU_CORNER_TPL || [];
  const saveCorners = () => { try { localStorage.setItem(CORNER_KEY, JSON.stringify(cornerLearned)); } catch (e) {} };
  // Gegenprobe mit den Startvorlagen: sieht ein (automatisch) gelerntes Eckzeichen klar wie ein ANDERER
  // Rang aus, ist es falsch gelernt (z. B. Log-Korrektur hat bei zwei gleichen Karten die falsche genommen)
  function contradictsBuiltin(cf, label) {
    let own = 1, oth = 1;
    const g = l => l === 11 || l === 14 ? 11 : l;
    for (const t of cornerBuiltin) {
      const d = cornerDist(cf, t);
      if (g(t.label) === g(label)) own = Math.min(own, d); else oth = Math.min(oth, d);
    }
    return oth < 0.2 && oth + 0.05 < own;
  }
  { // beim Laden aufräumen (nur automatisch Gelerntes; eigene Korrekturen bleiben)
    const n = cornerLearned.length;
    cornerLearned = cornerLearned.filter(t => t.src === "user" || !contradictsBuiltin(t, t.label));
    if (cornerLearned.length !== n) { console.log(`Rank corners: removed ${n - cornerLearned.length} wrongly learned`); saveCorners(); }
  }
  const CORNER_SURE = 0.25, CORNER_MARGIN = 0.08;
  // J und Joker haben dasselbe J oben – unterschieden wird an den Buchstaben darunter
  const jj = l => l === 11 || l === J ? 11 : l;
  function cornerClassify(cf) {
    if (!cf) return null;
    const by = {};
    for (const t of cornerLearned.concat(cornerBuiltin)) {
      const d = cornerDist(cf, t), k = jj(t.label);
      if (by[k] === undefined || d < by[k]) by[k] = d;
    }
    const ks = Object.keys(by).sort((a, b) => by[a] - by[b]);
    if (!ks.length) return null;
    let label = +ks[0];
    const dist = by[ks[0]], other = ks.length > 1 ? by[ks[1]] : 1;
    // Bube oder Joker: das „J“ sieht gleich aus. Unter dem J steht beim Joker „OKER“ (Streifen fast voll),
    // beim Buben das Farbsymbol und dann Kunstbild. Eindeutig: < 0.45 Bube, > 0.8 Joker. Dazwischen
    // (gemessen: Buben bis 0.62, Joker ab 0.58) entscheidet die nächstliegende Bube- bzw. Joker-Vorlage.
    if (label === 11) {
      if (cf.low > 0.8) label = J;
      else if (cf.low >= 0.45) {
        let dJ = 1, dK = 1;
        for (const t of cornerLearned.concat(cornerBuiltin)) {
          if (t.label === 11) dJ = Math.min(dJ, cornerDist(cf, t));
          else if (t.label === J) dK = Math.min(dK, cornerDist(cf, t));
        }
        if (dK < dJ) label = J;
      }
    }
    return { label, dist, other, sure: dist < CORNER_SURE && other - dist > CORNER_MARGIN };
  }
  // Neue Eckvorlage merken – nur wenn sie etwas Neues zeigt; je Rang und Stelle die neuesten 8
  function learnCorner(cf, label, src, pos) {
    if (!cf || !label) return false;
    const same = cornerLearned.filter(t => t.label === label && t.pos === pos);
    if (src !== "user" && same.some(t => cornerDist(cf, t) < 0.05)) return false;
    if (src !== "user" && contradictsBuiltin(cf, label)) return false;
    if (src === "user" || src === "log")   // Korrektur: widersprechende nahe Vorlagen löschen
      cornerLearned = cornerLearned.filter(t => t.label === label || jj(t.label) === jj(label) || cornerDist(cf, t) > 0.15);
    cornerLearned.push({ label, grid: cf.grid, low: cf.low, pos, src });
    const now = cornerLearned.filter(t => t.label === label && t.pos === pos);
    if (now.length > 8) cornerLearned.splice(cornerLearned.indexOf(now[0]), 1);
    saveCorners();
    return true;
  }

  // Merkmale mit Helligkeitsausgleich (Papierweiß der Karte -> PAPER_REF)
  function normFeature(img, box) {
    const P = img.paperLevel(box);
    img.setNorm(Math.max(0.8, Math.min(1.35, PAPER_REF / P)));
    const f = cardFeature(img, box);
    img.setNorm(1);
    f.paper = P;
    return f;
  }
  // Merkmale einer Karte: Bildkarte (Kunst) oder Zahlenkarte (großes Zeichen)
  function cardFeature(img, box) {
    const W = box.x1 - box.x0, H = box.y1 - box.y0;
    const ix0 = Math.round(box.x0 + 0.2 * W), ix1 = Math.round(box.x1 - 0.2 * W);
    const iy0 = Math.round(box.y0 + 0.2 * H), iy1 = Math.round(box.y1 - 0.2 * H);
    let dark = 0, tot = 0;
    for (let y = iy0; y < iy1; y++) for (let x = ix0; x < ix1; x++) { tot++; if (img.darkInk(x, y)) dark++; }
    const art = tot ? dark / tot : 0;
    if (art > 0.3) return cornerFeature(img, box, art);
    // großes Rangzeichen: erste farbige Zeilengruppe im mittleren Streifen
    const bx0 = Math.round(box.x0 + 0.2 * W), bx1 = Math.round(box.x1 - 0.2 * W);
    const by0 = Math.round(box.y0 + 0.1 * H), by1 = Math.round(box.y1 - 0.08 * H);
    const rowHas = [];
    for (let y = by0; y < by1; y++) { let c = 0; for (let x = bx0; x < bx1; x++) if (img.colorInk(x, y)) c++; rowHas.push(c >= 1); }
    let gy0 = -1, gy1 = -1;
    for (let i = 0; i < rowHas.length;) {
      if (!rowHas[i]) { i++; continue; }
      let j = i, gap = 0;
      while (j < rowHas.length && gap <= 1) { if (rowHas[j]) gap = 0; else gap++; j++; }
      const end = j - gap;
      if (end - i >= 0.1 * H) { gy0 = by0 + i; gy1 = by0 + end; break; }
      i = j;
    }
    if (gy0 < 0) return { type: "num", grid: new Array(GRID_W * GRID_H).fill(0), aspect: 1, art, empty: true };
    let gx0 = bx1, gx1 = bx0;
    for (let y = gy0; y < gy1; y++) for (let x = bx0; x < bx1; x++) if (img.colorInk(x, y)) {
      if (x < gx0) gx0 = x; if (x + 1 > gx1) gx1 = x + 1;
    }
    return { type: "num", grid: grid(img, img.colorInk, gx0, gy0, gx1, gy1),
      aspect: +((gx1 - gx0) / Math.max(1, gy1 - gy0)).toFixed(3), art, glyph: [gx0, gy0, gx1, gy1] };
  }

  // Bildkarten: Eckzeichen lesen. Bube/Dame/König haben einen farbigen Buchstaben,
  // der Joker schwarzes, senkrechtes „JOKER“. Pro Zeile wird erst ab dem Kartenrand
  // gelesen, damit Hintergrund neben gedrehten Karten nicht als Tinte zählt.
  function cornerFeature(img, box, art) {
    const W = box.x1 - box.x0, H = box.y1 - box.y0;
    const ww = Math.max(3, Math.round(0.14 * W));
    const inkT = (x, y) => !img.paper(x, y) && (img.colorInk(x, y) || img.darkInk(x, y));
    // je Zeile: Kartenrand suchen, dann schmale Spalte daneben auf Tinte prüfen
    const rowStart = y => { for (let x = box.x0 - 6; x < box.x0 + 0.4 * W; x++) if (img.paper(x, y)) return x; return -1; };
    const rowInk = y => { const xs = rowStart(y); if (xs < 0) return 0; let n = 0;
      for (let x = xs + 1; x < xs + ww; x++) if (inkT(x, y)) n++; return n; };
    // Joker: „OKE“ füllt die Spalte auch zwischen 22 % und 42 % der Höhe
    let inkRows = 0, rows = 0;
    for (let y = Math.round(box.y0 + 0.22 * H); y < box.y0 + 0.42 * H; y++) { rows++; if (rowInk(y) > 0) inkRows++; }
    const column = rows ? inkRows / rows : 0;
    // Buchstabe: Tinte in der Spalte zwischen 2 % und 15 % der Höhe
    let gx0 = Infinity, gx1 = -Infinity, gy0 = Infinity, gy1 = -Infinity;
    for (let y = Math.round(box.y0 + 0.02 * H); y < box.y0 + 0.15 * H; y++) {
      const xs = rowStart(y); if (xs < 0) continue;
      for (let x = xs + 1; x < xs + ww; x++) if (inkT(x, y)) {
        if (x < gx0) gx0 = x; if (x + 1 > gx1) gx1 = x + 1; if (y < gy0) gy0 = y; if (y + 1 > gy1) gy1 = y + 1;
      }
    }
    // Gesamtbild der Karte (Joker sehen immer gleich aus, Bildkarten je Farbe verschieden)
    const whole = grid(img, img.anyInk, Math.round(box.x0 + 0.1 * W), Math.round(box.y0 + 0.08 * H),
      Math.round(box.x1 - 0.1 * W), Math.round(box.y1 - 0.08 * H));
    const base = { type: "art", art, column: +column.toFixed(3) };
    if (gx0 === Infinity) return { ...base, grid: new Array(GRID_W * GRID_H).fill(0).concat(whole), aspect: 1 };
    return { ...base, grid: grid(img, inkT, gx0, gy0, gx1, gy1).concat(whole),
      aspect: +((gx1 - gx0) / Math.max(1, gy1 - gy0)).toFixed(3), glyph: [gx0, gy0, gx1, gy1] };
  }

  // Weißes Rangzeichen auf einem leeren Brettfeld (dient als Ersatzvorlage)
  function slotGlyph(img, s) {
    const g = GEOM.board(s);
    const x0 = Math.round(g.cx - 24), x1 = Math.round(g.cx + 24), y0 = Math.round(g.cy - 26), y1 = Math.round(g.cy + 30);
    // Helligkeitsausgleich: hellster Wert im Fenster (die weiße Ziffer) wird auf GLYPH_REF gezogen
    const P = img.brightest({ x0, y0, x1, y1 });
    img.setNorm(P > 60 ? Math.max(0.85, Math.min(1.35, GLYPH_REF / P)) : 1);
    let gx0 = x1, gx1 = x0, gy0 = y1, gy1 = y0, c = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (img.glyphWhite(x, y)) {
      c++; if (x < gx0) gx0 = x; if (x + 1 > gx1) gx1 = x + 1; if (y < gy0) gy0 = y; if (y + 1 > gy1) gy1 = y + 1;
    }
    const out = c < 25 ? null : { type: "num", grid: grid(img, img.glyphWhite, gx0, gy0, gx1, gy1),
      aspect: +((gx1 - gx0) / Math.max(1, gy1 - gy0)).toFixed(3) };
    img.setNorm(1);
    return out;
  }

  // ---------- Vorlagen ----------
  const builtin = (window.PORTAU_TEMPLATES || []).map(t => ({ ...t, src: "builtin" }));
  let learned = [];
  try { learned = JSON.parse(localStorage.getItem(STORE_KEY) || "[]"); } catch (e) { learned = []; }
  // v2 → v3 übernehmen: KI-gelernte Vorlagen behalten (sonst müsste wieder fast jede Karte zur KI),
  // nur "user"-Vorlagen verwerfen – darunter waren falsche aus der Log-Korrektur nach Tauschen
  if (!learned.length) try {
    const old = JSON.parse(localStorage.getItem("portau-templates-v2") || "[]");
    learned = old.filter(t => t.src !== "user" && !t.disputed);
    if (learned.length) localStorage.setItem(STORE_KEY, JSON.stringify(learned));
  } catch (e) {}
  try { localStorage.removeItem("portau-templates-v1"); localStorage.removeItem("portau-templates-v2"); } catch (e) {}
  function saveLearned() { try { localStorage.setItem(STORE_KEY, JSON.stringify(learned)); } catch (e) {} }

  function dist(a, b) {
    let s = 0; for (let i = 0; i < a.grid.length; i++) s += Math.abs(a.grid[i] - b.grid[i]);
    return s / a.grid.length + 0.15 * Math.abs(Math.log((a.aspect || 1) / (b.aspect || 1)));
  }
  let slotTemplates = [];   // aus leeren Brettfeldern des aktuellen Bildes
  function templates() { return learned.concat(builtin); }

  // Bildkarten werden nur mit Vorlagen derselben Stelle (Hand, Gegner, Brett) verglichen,
  // weil Größe und Neigung der Karten dort jeweils gleich sind.
  function classify(feat, allowed, pos) {
    let best = null;
    const byLabel = {};
    const pool = templates().concat(feat.type === "num" ? slotTemplates : []);
    for (const t of pool) {
      if (t.type !== feat.type || (allowed && !allowed.includes(t.label))) continue;
      if (pos && t.pos && t.pos !== pos) continue;
      if (t.outvoted) continue;   // von späteren KI-Lesungen überstimmt
      const d = dist(feat, t) + (t.src === "slot" ? 0.06 : 0);
      if (!best || d < best.dist) best = { label: t.label, dist: d, src: t.src, tpl: t };
      // nächste Vorlage eines ANDEREN Rangs merken (für die Eindeutigkeitsprüfung)
      byLabel[t.label] = Math.min(byLabel[t.label] ?? Infinity, d);
    }
    if (best) {
      let other = Infinity;
      for (const l in byLabel) if (+l !== best.label) other = Math.min(other, byLabel[l]);
      best.other = other;
    }
    return best;
  }
  function learn(feat, label, src, pos) {
    if (!feat || feat.empty) return;
    const t = { type: feat.type, label, grid: feat.grid, aspect: feat.aspect, src: src || "user" };
    if (pos) t.pos = pos;
    // Korrektur durch den Nutzer: widersprechende Vorlagen derselben Stelle löschen
    // (meist eine früher falsch gelesene KI-Antwort, die sonst immer wieder greift)
    if (t.src === "user" || t.src === "log") {
      const lim = t.type === "art" ? ART_SURE * 1.5 : NUM_SURE * 1.5;
      learned = learned.filter(u => !(u.type === t.type && u.pos === t.pos && u.label !== label && dist(t, u) < lim));
    }
    learned.push(t);
    // je Rang, Typ und Stelle höchstens 12 gelernte Vorlagen behalten (die neuesten)
    const same = learned.filter(u => u.type === t.type && u.label === label && u.pos === t.pos);
    if (same.length > 12) learned.splice(learned.indexOf(same[0]), 1);
    // KI-Antworten erst trauen, wenn mehrere Lesungen (mit verschiedenen Bildgrößen) dieser
    // Karte übereinstimmen und die Mehrheit haben – ein einzelner Lesefehler wird so überstimmt.
    if (t.src === "ki") {
      const lim = t.type === "art" ? ART_SURE : NUM_SURE;
      const near = learned.filter(u => u.src === "ki" && u.type === t.type && u.pos === t.pos && dist(t, u) < lim);
      const votes = {};
      for (const u of near) votes[u.label] = (votes[u.label] || 0) + 1;
      for (const u of near) {
        u.conf = votes[u.label];
        u.disputed = Object.keys(votes).some(l => +l !== u.label && votes[l] >= u.conf);
        u.outvoted = Object.keys(votes).some(l => +l !== u.label && votes[l] > u.conf);
      }
    }
    saveLearned();
  }
  function forget() { learned = []; saveLearned(); cornerLearned = []; saveCorners(); }

  const ART_SURE = 0.08;   // Bildkarte gilt als wiedererkannt, wenn eine Vorlage so nah ist
  const NUM_SURE = 0.06;   // dito für Zahlenkarten; alles darüber liest die KI
  const MARGIN = 0.02;     // so viel weiter weg muss der nächste andere Rang sein, sonst liest die KI
  // unbestätigte KI-Vorlagen (nur einmal gelesen) gelten noch nicht als sicher
  // Korrekturen (von dir oder aus dem Warframe-Log) gelten bei sehr naher Übereinstimmung immer –
  // auch wenn eine mitgelieferte Vorlage eines anderen Rangs ähnlich nah ist
  const sure = (c, lim) => c && c.dist < lim && (
    ((c.src === "user" || c.src === "log") && c.dist < lim * 0.5) ||
    (c.other - c.dist > MARGIN && !(c.src === "ki" && ((c.tpl.conf || 1) < 2 || c.tpl.disputed))));

  // ---------- Gesamtanalyse ----------
  function analyse(source) {
    const cv = document.createElement("canvas"); cv.width = REF_W; cv.height = REF_H;
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, REF_W, REF_H);
    const img = makeImg(ctx.getImageData(0, 0, REF_W, REF_H));
    const sw = source.videoWidth || source.naturalWidth || source.width;
    const sh = source.videoHeight || source.naturalHeight || source.height;
    const aspectOk = Math.abs(sw / sh - REF_W / REF_H) < 0.08;

    const out = { board: [], my: [], opp: [], canvas: cv, aspectOk, size: [sw, sh] };
    slotTemplates = [];
    let slotsSeen = 0;

    for (let s = 1; s <= 13; s++) {
      const box = cardBox(img, GEOM.board(s));
      const entry = { pos: "board", idx: s, box };
      if (box.frac < 0.1) {
        entry.state = "empty";
        const sg = slotGlyph(img, s);
        if (sg) { slotsSeen++; if (s >= 2 && s <= 10) slotTemplates.push({ ...sg, label: s, src: "slot" }); }
      } else {
        slotsSeen++;
        const f = normFeature(img, box); entry.feat = f;
        entry.cf = rankFeature(img, "board", GEOM.board(s).cx, box.y0, f.paper);
        const cc = s > 10 ? cornerClassify(entry.cf) : null;
        if (f.type === "num") { entry.state = "card"; entry.dist = 0; }
        else if (s <= 10) { entry.state = "joker"; }   // Bild auf Zahlenfeld = immer Joker
        else if (cc && cc.sure && (cc.label === s || cc.label === J)) {
          // Feld B/D/K: Eckzeichen entscheidet zwischen passender Karte und Joker
          entry.state = cc.label === J ? "joker" : "card"; entry.dist = cc.dist; entry.src = "corner";
        } else {
          // Feld B/D/K: Bildkarte kann die passende Karte oder ein Joker sein
          const c = classify(f, [s, J], "board");
          if (sure(c, ART_SURE)) { entry.state = c.label === J ? "joker" : "card"; entry.dist = c.dist; }
          else { entry.state = "pending"; entry.guess = c ? (c.label === J ? "joker" : "card") : "card"; }
        }
      }
      out.board.push(entry);
    }
    for (const [key, n] of [["my", 4], ["opp", 4]]) {
      const found = findHandCards(img, key);
      for (let i = 0; i < n; i++) {
        const g = found.length ? found[i] : GEOM[key](i);
        const box = cardBox(img, g || GEOM[key](i));
        const entry = { pos: key, idx: i, box, gap: !!(g && g.gap) };
        if (!g || box.frac < 0.25) { entry.state = "empty"; out[key].push(entry); continue; }
        const f = normFeature(img, box); entry.feat = f;
        // zuerst das Eckzeichen: ist es eindeutig, steht die Karte fest
        entry.cf = rankFeature(img, key, g.cx, box.y0, f.paper);
        const cc = cornerClassify(entry.cf); entry.corner = cc;
        if (cc && cc.sure && (f.type === "art") === (cc.label >= 11)) {
          entry.state = "card"; entry.label = cc.label; entry.dist = cc.dist; entry.src = "corner";
          out[key].push(entry); continue;
        }
        if (f.type === "art") {
          const c = classify(f, [11, 12, 13, J], key);
          if (sure(c, ART_SURE)) { entry.state = "card"; entry.label = c.label; entry.dist = c.dist; }
          else { entry.state = "pending"; entry.guess = c ? c.label : 12; entry.dist = c ? c.dist : 1; }
        } else {
          const c = classify(f, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], key);
          if (sure(c, NUM_SURE)) { entry.state = "card"; entry.label = c.label; entry.dist = c.dist; }
          else { entry.state = "pending"; entry.guess = c ? c.label : 1; entry.dist = c ? c.dist : 1; }
        }
        out[key].push(entry);
      }
    }
    out.valid = slotsSeen >= 10;
    out.pending = out.board.concat(out.my, out.opp).filter(e => e.state === "pending");
    return out;
  }

  // Ohne KI: unsichere Bildkarten mit der besten Vermutung auffüllen (rot markiert)
  function resolveByGuess(res) {
    for (const e of res.pending) {
      e.unsure = true;
      if (e.pos === "board") e.state = e.guess;
      else { e.state = "card"; e.label = e.guess; }
    }
    res.pending = [];
  }

  // Sammelbild aller offenen Bildkarten für das Sprachmodell (PNG, Base64)
  function compositeOf(res, entries, h) {
    h = h || 140;
    // etwas Rand um die Karte, damit das Eckzeichen gedrehter Karten nicht abgeschnitten wird
    const crops = entries.map(e => {
      const W = e.box.x1 - e.box.x0, H = e.box.y1 - e.box.y0, p = Math.round(0.08 * Math.max(W, H));
      const b = { x0: e.box.x0 - p, y0: e.box.y0 - p, x1: e.box.x1 + p, y1: e.box.y1 + p };
      return { b, w: Math.round((b.x1 - b.x0) * h / (b.y1 - b.y0)) };
    });
    const cv = document.createElement("canvas");
    cv.width = crops.reduce((s, c) => s + c.w + 20, 20); cv.height = h + 40;
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#282828"; ctx.fillRect(0, 0, cv.width, cv.height);
    let x = 20;
    for (const c of crops) {
      ctx.drawImage(res.canvas, c.b.x0, c.b.y0, c.b.x1 - c.b.x0, c.b.y1 - c.b.y0, x, 20, c.w, h);
      x += c.w + 20;
    }
    return cv.toDataURL("image/png").split(",")[1];
  }

  // Fragt ein Bildmodell über die OpenAI-kompatible Schnittstelle (LM Studio) nach den
  // Rängen der Karten. Liefert Ränge 1–13, 14 = Joker.
  // Bildhöhen der Abfragen im Wechsel: das Modell verliest sich je nach Größe an anderen Karten
  const VIEWS = [140, 150];   // 130/160 waren knapper, 110/120/180 fehlerhaft – mehr Größen machen die KI nur langsamer
  let viewNo = 0;
  async function askModel(res, entries, cfg) {
    const n = entries.length;
    const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "JOKER"];
    const prompt = `The image shows ${n} playing card${n > 1 ? "s" : ""} in a row, left to right. For each card read its rank from the index in the top-left corner (A, 2-10, J, Q, K). A card with the word JOKER written vertically is a JOKER. Reply with JSON: {"cards": [...]} containing ${n} strings, each one of ${RANKS.join(", ")}.`;
    const body = {
      model: cfg.model || undefined, temperature: 0, max_tokens: 300, stream: false,
      reasoning_effort: "none",   // Qwen3.5 sonst erst seitenlang „nachdenken“
      messages: [{ role: "user", content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: "data:image/png;base64," + compositeOf(res, entries, VIEWS[viewNo++ % VIEWS.length]) } },
      ] }],
      response_format: { type: "json_schema", json_schema: { name: "cards", strict: true, schema: {
        type: "object", required: ["cards"], additionalProperties: false,
        properties: { cards: { type: "array", minItems: n, maxItems: n, items: { type: "string", enum: RANKS } } },
      } } },
    };
    const r = await fetch(cfg.url.replace(/\/$/, "") + "/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data.error && (data.error.message || data.error)) || "response " + r.status);
    const text = data.choices && data.choices[0].message.content || "";
    const m = text.match(/\{[\s\S]*\}/);
    const arr = m ? JSON.parse(m[0]).cards : null;
    if (!Array.isArray(arr) || arr.length !== n) throw new Error("unexpected response: " + text.slice(0, 80));
    return arr.map(v => RANKS.indexOf(String(v).toUpperCase()) + 1 || 12);
  }

  // ---------- Wer ist am Zug? („PLAYING“ / „WAITING“ unter den Porträts links) ----------
  const LABEL_BOX = { opp: [80, 250, 185, 285], my: [80, 731, 185, 764] };
  function labelFeature(res, who) {
    const [x0, y0, x1, y1] = LABEL_BOX[who];
    const d = res.canvas.getContext("2d", { willReadFrequently: true }).getImageData(x0, y0, x1 - x0, y1 - y0).data;
    const W = x1 - x0, H = y1 - y0;
    const white = (x, y) => { const i = (y * W + x) * 4; return Math.min(d[i], d[i + 1], d[i + 2]) > 190; };
    let gx0 = W, gx1 = 0, gy0 = H, gy1 = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (white(x, y)) {
      n++; if (x < gx0) gx0 = x; if (x + 1 > gx1) gx1 = x + 1; if (y < gy0) gy0 = y; if (y + 1 > gy1) gy1 = y + 1;
    }
    if (n < 120 || gx1 - gx0 < 40) return null;
    // 16 × 6 Dichteraster über dem Text
    const GW = 16, GH = 6, g = [];
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const ax = gx0 + Math.floor(i * (gx1 - gx0) / GW), bx = gx0 + Math.floor((i + 1) * (gx1 - gx0) / GW);
      const ay = gy0 + Math.floor(j * (gy1 - gy0) / GH), by = gy0 + Math.floor((j + 1) * (gy1 - gy0) / GH);
      let c = 0, t = 0;
      for (let y = ay; y < Math.max(by, ay + 1); y++) for (let x = ax; x < Math.max(bx, ax + 1); x++) { t++; if (white(x, y)) c++; }
      g.push(+(c / t).toFixed(2));
    }
    return g;
  }
  // Vorlagen aus echten Screenshots (gleiche Schrift für beide Spieler)
  const TURN_TPL = {
    playing: window.PORTAU_TURN_TPL && window.PORTAU_TURN_TPL.playing,
    waiting: window.PORTAU_TURN_TPL && window.PORTAU_TURN_TPL.waiting,
  };
  function labelOf(res, who) {
    const f = labelFeature(res, who);
    if (!f || !TURN_TPL.playing || !TURN_TPL.waiting) return null;
    const dist = t => f.reduce((s, v, i) => s + Math.abs(v - t[i]), 0) / f.length;
    const p = dist(TURN_TPL.playing), w = dist(TURN_TPL.waiting);
    if (Math.min(p, w) > 0.25 || Math.abs(p - w) < 0.04) return null;   // unklar
    return p < w ? "playing" : "waiting";
  }
  // "me", "opp" oder null (nicht erkennbar)
  function turnOf(res) {
    const me = labelOf(res, "my"), op = labelOf(res, "opp");
    if (me === "playing" || op === "waiting") return me === "waiting" || op === "playing" ? null : "me";
    if (me === "waiting" || op === "playing") return "opp";
    return null;
  }

  // ---------- Ergebnis-Banner („YOU WIN“ / „YOU LOSE“) ----------
  // Goldene Schrift oben in der Mitte; Hintergrund blaugrün bei Sieg, rot bei Niederlage.
  function bannerCheck(res) {
    const ctx = res.canvas.getContext("2d", { willReadFrequently: true });
    const a = ctx.getImageData(840, 100, 320, 90).data;
    let gold = 0, n = 0;
    for (let i = 0; i < a.length; i += 8) {
      const r = a[i], g = a[i + 1], b = a[i + 2]; n++;
      if (r > 150 && g > 110 && b < 110 && r - b > 90 && r >= g) gold++;
    }
    const bg = ctx.getImageData(500, 300, 260, 200).data;
    let R = 0, G = 0, B = 0;
    for (let i = 0; i < bg.length; i += 16) { R += bg[i]; G += bg[i + 1]; B += bg[i + 2]; }
    // rot = Niederlage, blaugrün = Sieg, neutral (bräunlich) = Unentschieden
    const tint = R > G * 1.6 && R > B * 1.6 ? "loss" : G > R * 1.6 ? "win" : "draw";
    return { banner: gold / n > 0.12, tint };
  }
  async function askBanner(res, cfg) {
    const cv = document.createElement("canvas"); cv.width = 600; cv.height = 540;
    cv.getContext("2d").drawImage(res.canvas, 700, 80, 600, 540, 0, 0, 600, 540);
    const prompt = `This is the result screen of a card game. Read: the big title (YOU WIN, YOU LOSE or a draw/tie), ` +
      `the credit amount below it (number without sign, 0 if no amount is shown), and the POINTS of the LEFT player (me) and of the RIGHT player (opponent). ` +
      `Reply with JSON {"result": "WIN"|"LOSE"|"DRAW", "amount": number, "myPoints": number, "oppPoints": number}.`;
    const body = {
      model: cfg.model || undefined, temperature: 0, max_tokens: 200, stream: false, reasoning_effort: "none",
      messages: [{ role: "user", content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: cv.toDataURL("image/png") } },
      ] }],
      response_format: { type: "json_schema", json_schema: { name: "banner", strict: true, schema: {
        type: "object", additionalProperties: false, required: ["result", "amount", "myPoints", "oppPoints"],
        properties: { result: { type: "string", enum: ["WIN", "LOSE", "DRAW"] }, amount: { type: "integer" },
          myPoints: { type: "integer" }, oppPoints: { type: "integer" } } } } },
    };
    const r = await fetch(cfg.url.replace(/\/$/, "") + "/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data.error && (data.error.message || data.error)) || "response " + r.status);
    const text = data.choices && data.choices[0].message.content || "";
    const m = text.match(/\{[\s\S]*\}/);
    const o = m ? JSON.parse(m[0]) : null;
    if (!o || !o.result) throw new Error("unexpected response: " + text.slice(0, 80));
    return { result: o.result === "WIN" ? "win" : o.result === "LOSE" ? "loss" : "draw",
      amount: o.amount, my: o.myPoints, their: o.oppPoints };
  }

  // Bretterkennung als Lernquelle: Zahlenkarte auf Feld s ist immer Rang s
  function autoLearn(res) {
    let added = 0;
    // Eckzeichen vom Brett: der Rang steht durch das Feld fest (Joker: senkrechtes „JOKER“).
    // Liest das Eckzeichen eindeutig etwas anderes, ist eher die Brett-Erkennung falsch – dann nicht lernen.
    for (const e of res.board) {
      if (!e.cf || (e.state !== "card" && e.state !== "joker")) continue;
      const label = e.state === "joker" ? J : e.idx;
      if (label === J ? e.cf.low < 0.45 : e.cf.low > 0.8) continue;   // Merkmal widerspricht klar
      const cc = cornerClassify(e.cf);
      if (cc && cc.sure && cc.label !== label) continue;
      learnCorner(e.cf, label, "board", "board");   // zählt nicht als neue Vorlage fürs Neu-Analysieren
    }
    for (const e of res.board) {
      if (!e.feat || e.feat.empty) continue;
      if (e.state === "card" && e.feat.type === "num" && e.idx <= 10) {
        const c = classify(e.feat, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        if (!c || c.label !== e.idx || c.dist > 0.09) { learn(e.feat, e.idx, "auto"); added++; }
      } else if (e.state === "joker" && e.idx <= 10) {
        // Joker auf einem Zahlenfeld ist sicher erkannt: als Joker-Vorlage fürs Brett merken
        const c = classify(e.feat, [11, 12, 13, J], "board");
        if (!c || c.label !== J || c.dist > ART_SURE / 2) { learn(e.feat, J, "auto", "board"); added++; }
      }
    }
    return added;
  }

  window.PortauVision = { analyse, learn, forget, autoLearn, classify, resolveByGuess, askModel, bannerCheck, askBanner, turnOf, labelFeature, labelOf, featDist: dist, findHandCards, GEOM, REF_W, REF_H,
    learnedCount: () => learned.length, _dump: () => templates(),
    rankFeature, cornerClassify, cornerDist, learnCorner, cornerCount: () => cornerLearned.length };
})();
