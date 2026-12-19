// Portau-Spielengine mit Expectimax-Suche.
// Läuft als Web Worker (über Blob erzeugt, damit es auch per file:// funktioniert)
// und ist zusätzlich im Hauptthread nutzbar.
function portauEngine(self) {
  "use strict";
  const J = 14;              // Joker-Kennung (Ränge 1..13 = Ass..König)
  const HAND_MAX = 4;
  const DECK_PER_RANK = 4, DECK_JOKERS = 4;
  const JOKER_BONUS = 2.5;   // Wert eines Jokers auf der Hand am Horizont
  const BLOCK_TIE = 0.75;    // so nah am besten Zug gilt ein Zug als gleichwertig (Blockier-Vorrang)
  const DEAD = 15;           // Platzhalter für eine gezogene Karte, die nicht mehr spielbar ist
  const DEEP_DRAWS = 5;      // so viele Nachziehkarten werden auf tiefen Ebenen betrachtet
  const DEEP_JOKERS = 4;     // so viele Joker-Züge pro Stellung bei Horizont ab 5
  // Spielende in Reichweite: Sieg zählt (Einsatz wird gewonnen/verloren), nicht der Punkteabstand.
  // Wert = WIN_B × Siegchance (Unentschieden halb) + Punkteabstand als Feinsortierung.
  const WIN_B = 10000;
  const PASS_SAMPLES = 6;    // Stichproben für die neue Hand nach „Trade all & end turn“
  let CTX = { d0: 0, B: 0 };   // d0 = aktueller Spielstand (ich − Gegner), B = WIN_B im Endspiel
  // Brett: Array(14), Index 1..13 -> 0 leer, 1 Karte, 2 Joker (meiner), 3 Joker (Gegner)
  const EMPTY = 0, CARD = 1, JM = 2, JO = 3;

  function slotScore(board, s) {
    let l = s - 1; while (l >= 1 && !board[l]) l--;
    let r = s + 1; while (r <= 13 && !board[r]) r++;
    if (l < 1 || r > 13) return 2;
    return (s - l === r - s) ? 7 : 4;
  }
  function emptyCount(board) { let n = 0; for (let s = 1; s <= 13; s++) if (!board[s]) n++; return n; }
  function sevenSlots(board) {
    const a = []; for (let s = 1; s <= 13; s++) if (!board[s] && slotScore(board, s) === 7) a.push(s); return a;
  }

  function genMoves(board, hand, who, pruneJokers) {
    const moves = [], seen = new Set();
    const foeJ = who === 0 ? JO : JM;
    for (const c of hand) {
      if (c === DEAD || seen.has(c)) continue; seen.add(c);
      if (c === J) {
        const js = [];
        for (let s = 1; s <= 13; s++) if (!board[s]) js.push({ card: J, slot: s, pts: slotScore(board, s), kind: "joker" });
        if (pruneJokers) {
          const good = js.filter(m => m.pts >= 4);
          moves.push(...(good.length ? good : js.slice(0, 3)));
        } else moves.push(...js);
      } else if (!board[c]) {
        moves.push({ card: c, slot: c, pts: slotScore(board, c), kind: "place" });
      } else if (board[c] === foeJ) {
        moves.push({ card: c, slot: c, pts: 0, kind: "steal" });
      }
    }
    return moves;
  }
  function applyMove(board, hand, mv, who) {
    const b = board.slice(), h = hand.slice();
    h.splice(h.indexOf(mv.card), 1);
    if (mv.kind === "joker") b[mv.slot] = who === 0 ? JM : JO;
    else { b[mv.slot] = CARD; if (mv.kind === "steal") h.push(J); }
    return { b, h };
  }
  // Noch ziehbare Karten = Deck minus Brett minus beide Hände
  function poolCounts(board, my, opp) {
    const cnt = new Array(15).fill(DECK_PER_RANK); cnt[0] = 0; cnt[J] = DECK_JOKERS;
    for (let s = 1; s <= 13; s++) { if (board[s] === CARD) cnt[s]--; else if (board[s]) cnt[J]--; }
    for (const c of my) cnt[c]--;
    for (const c of opp) cnt[c]--;
    for (let i = 0; i < 15; i++) if (cnt[i] < 0) cnt[i] = 0;
    return cnt;
  }
  function leaf(board, my, opp) {
    if (!emptyCount(board)) return 0;
    let v = 0;
    for (const c of my) if (c === J) v += JOKER_BONUS;
    for (const c of opp) if (c === J) v -= JOKER_BONUS;
    return v;
  }

  // Expectimax. who: 0 = ich, 1 = Gegner. Wert = meine Punkte − Gegnerpunkte ab hier.
  // Nach jedem Legen zieht der Spieler eine Karte (Zufallsknoten), aber nur, wenn er
  // innerhalb des Horizonts noch einmal am Zug ist – sonst spielt die Karte keine Rolle.
  // rootPlies: Horizont der Wurzel; ab der dritten Zufallsebene wird gröber gerechnet
  function makeSearch(rootPlies, pointsOnly) {
    rootPlies = rootPlies || 0;
    const B = pointsOnly ? 0 : CTX.B;
    const memo = new Map();
    // Brett voll = Spiel vorbei: Sieg/Niederlage nach Endstand (acc = Punkte seit der Wurzel)
    const terminal = acc => { const fin = CTX.d0 + acc; return B * (fin > 0 ? 1 : fin === 0 ? 0.5 : 0); };
    let nodes = 0;
    function key(board, my, opp, who, plies) {
      return board.join("") + "|" + my.slice().sort((a, b) => a - b).join(",") + "|" +
        opp.slice().sort((a, b) => a - b).join(",") + "|" + who + plies;
    }
    function value(board, my, opp, who, plies, passed, acc) {
      acc = acc || 0;
      const empty = emptyCount(board);
      if (!empty) return terminal(acc);
      if (plies <= 0) return leaf(board, my, opp);
      // Endstand hängt von den bisherigen Punkten ab, sobald das Ende erreichbar ist
      const k = key(board, my, opp, who, plies) + (passed ? "p" : "") + (B && empty <= plies ? "|" + acc : "");
      const hit = memo.get(k); if (hit !== undefined) return hit;
      nodes++;
      const hand = who === 0 ? my : opp;
      let moves = genMoves(board, hand, who, true);
      // Bei großem Horizont: unterhalb der Wurzel nur die punktstärksten Joker-Züge
      if (rootPlies >= 5) {
        const jm = moves.filter(m => m.kind === "joker");
        if (jm.length > DEEP_JOKERS) {
          jm.sort((x, y) => y.pts - x.pts);
          const keep = new Set(jm.slice(0, DEEP_JOKERS));
          moves = moves.filter(m => m.kind !== "joker" || keep.has(m));
        }
      }
      let res;
      if (!moves.length) {
        res = passed ? leaf(board, my, opp) : passTurn(board, my, opp, who, plies, acc, k);
      } else {
        res = who === 0 ? -Infinity : Infinity;
        for (const mv of moves) {
          const p = who === 0 ? mv.pts : -mv.pts;
          const v = p + after(board, my, opp, mv, who, plies, acc + p);
          if (who === 0 ? v > res : v < res) res = v;
        }
      }
      memo.set(k, res);
      return res;
    }
    // Keine Karte spielbar: „Trade all & end turn“ – Hand abwerfen, 4 neue Karten, der Gegner ist dran.
    // Die neue Hand wird mit festen Stichproben angenähert (gleiche Stellung = gleiche Stichproben).
    function passTurn(board, my, opp, who, plies, acc, seedKey) {
      const hand = who === 0 ? my : opp;
      const pool = poolCounts(board, my, opp);
      const flat = [];
      for (let c = 1; c < 15; c++) for (let i = 0; i < pool[c]; i++) flat.push(c);
      if (!flat.length || plies - 1 < 2) return value(board, my, opp, 1 - who, plies - 1, true, acc);
      let seed = 0;
      for (let i = 0; i < seedKey.length; i++) seed = (seed * 31 + seedKey.charCodeAt(i)) >>> 0;
      const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
      const n = Math.min(HAND_MAX, flat.length);
      let ev = 0;
      for (let k = 0; k < PASS_SAMPLES; k++) {
        const p = flat.slice(), h = [];
        for (let i = 0; i < n; i++) h.push(p.splice(Math.floor(rnd() * p.length), 1)[0]);
        ev += value(board, who === 0 ? h : my, who === 0 ? opp : h, 1 - who, plies - 1, true, acc) / PASS_SAMPLES;
      }
      return ev;
    }
    function after(board, my, opp, mv, who, plies, acc) {
      acc = acc || 0;
      const { b, h } = applyMove(board, who === 0 ? my : opp, mv, who);
      const nm = who === 0 ? h : my, no = who === 0 ? opp : h;
      const movesAgain = plies - 1 >= 2;   // ist derselbe Spieler im Horizont noch einmal dran?
      if (!movesAgain || h.length >= HAND_MAX) return value(b, nm, no, 1 - who, plies - 1, false, acc);
      const pool = poolCounts(b, nm, no);
      let total = 0; for (let i = 1; i < 15; i++) total += pool[i];
      if (!total) return value(b, nm, no, 1 - who, plies - 1, false, acc);
      // Ergebnisse bündeln: Karten, deren Feld fest belegt ist, sind für den Rest des
      // Spiels tot und alle gleichwertig -> ein gemeinsamer Zweig mit der Karte DEAD.
      const ownJ = who === 0 ? JM : JO;
      const outcomes = [];
      let dead = 0;
      for (let c = 1; c < 15; c++) {
        if (!pool[c]) continue;
        if (c !== J && (b[c] === CARD || b[c] === ownJ)) dead += pool[c];
        else outcomes.push([c, pool[c]]);
      }
      // Tiefere Zufallsebenen (ab dem 3. Nachziehen) nur mit den wahrscheinlichsten Karten
      if (rootPlies - plies >= 2 && outcomes.length > DEEP_DRAWS) {
        outcomes.sort((x, y) => y[1] - x[1]);
        outcomes.length = DEEP_DRAWS;
      }
      if (dead) outcomes.push([DEAD, dead]);
      let sum = 0; for (const o of outcomes) sum += o[1];
      let ev = 0;
      for (const [c, n] of outcomes) {
        const h2 = h.concat([c]);
        ev += (n / sum) * value(b, who === 0 ? h2 : my, who === 0 ? opp : h2, 1 - who, plies - 1, false, acc);
      }
      return ev;
    }
    return { value, after, passTurn, nodes: () => nodes, key };
  }

  // Bewertet alle eigenen Züge. oppHands: eine bekannte Hand oder Stichproben.
  function evaluate(board, my, oppHands, plies) {
    const moves = genMoves(board, my, 0, false);
    const idx = moves.map((_, i) => i);
    const vals = evaluateValues(board, my, oppHands, plies, idx);
    const plain = CTX.B ? evaluateValues(board, my, oppHands, plies, idx, true) : null;
    return finalize(board, my, oppHands, moves.map((mv, i) => withWin({ ...mv, value: vals[i] }, plain && plain[i])));
  }
  // Im Endspiel: Siegchance und reine Punktebilanz zur Anzeige ergänzen
  function withWin(r, plain) {
    if (!CTX.B) return r;
    r.win = Math.max(0, Math.min(1, Math.round(r.value / CTX.B * 100) / 100));
    r.balance = plain;
    return r;
  }
  // Nur die Bewertungen ausgewählter Wurzelzüge (Indizes in genMoves) – parallelisierbar
  function evaluateValues(board, my, oppHands, plies, indices, pointsOnly) {
    const moves = genMoves(board, my, 0, false);
    const out = {};
    for (const i of indices) out[i] = 0;
    for (const opp of oppHands) {
      const S = makeSearch(plies, pointsOnly);
      for (const i of indices) out[i] += (moves[i].pts + S.after(board, my, opp, moves[i], 0, plies, moves[i].pts)) / oppHands.length;
    }
    return out;
  }
  // Erklärungen, Blockier-Info und Sortierung zu fertig bewerteten Zügen
  function finalize(board, my, oppHands, results) {
    // Bekannte Gegnerkarten (bei Stichproben nur die in allen Händen vorhandenen)
    const knownOpp = oppHands.length === 1 ? oppHands[0] : commonCards(oppHands);
    for (const r of results) {
      const { b, h } = applyMove(board, my, r, 0);
      r.opens = sevenSlots(b);
      r.plan = planLine(b, h, oppHands.length === 1 ? oppHands[0] : null);
      // Blockieren: Feld besetzen, für das der Gegner die passende Karte hält -> seine Karte ist tot
      r.blocks = r.kind === "steal" ? 0 : knownOpp.filter(c => c === r.slot).length;
    }
    results.sort((a, b) => b.value - a.value || b.pts - a.pts);
    // Gleichwertige Züge (bis BLOCK_TIE hinter dem besten): der blockierende gewinnt
    if (results.length > 1) {
      const top = results[0].value;
      const near = results.filter(r => top - r.value <= BLOCK_TIE);
      const rest = results.filter(r => top - r.value > BLOCK_TIE);
      near.sort((a, b) => b.blocks - a.blocks || b.value - a.value || b.pts - a.pts);
      if (near[0] !== results[0] && near[0].blocks > results[0].blocks) near[0].tieBlock = true;
      return near.concat(rest);
    }
    return results;
  }
  function commonCards(hands) {
    let common = hands[0].slice();
    for (const h of hands.slice(1)) {
      const rest = h.slice();
      common = common.filter(c => { const i = rest.indexOf(c); if (i < 0) return false; rest.splice(i, 1); return true; });
    }
    return common;
  }

  // Erklärung: wahrscheinlichste Antwort des Gegners und dein Folgezug mit bekannten Karten
  function planLine(board, myRest, opp) {
    if (!opp || !emptyCount(board)) return null;
    const S = makeSearch(0, true);
    const om = genMoves(board, opp, 1, true);
    let best = null, bestV = Infinity;
    for (const mv of om) {
      const { b, h } = applyMove(board, opp, mv, 1);
      const v = -mv.pts + S.value(b, myRest, h, 0, 1, false);
      if (v < bestV) { bestV = v; best = mv; }
    }
    const threat = sevenSlots(board).filter(s => opp.includes(s) && !board[s] || (opp.includes(J)));
    const line = { opp: best, threats: [...new Set(threat)] };
    if (best) {
      const { b } = applyMove(board, opp, best, 1);
      const mm = genMoves(b, myRest, 0, false).sort((x, y) => y.pts - x.pts);
      line.mine = mm[0] || null;
    }
    return line;
  }

  // Tausch: Karte c abwerfen, zufällige Karte ziehen, dann bester Zug. −1 Punkt.
  // locked: per Tausch erhaltene Karten – dürfen nicht noch einmal getauscht werden
  function evaluateSwaps(board, my, oppHands, plies, locked) {
    const tradable = locked && locked.length ? (() => { const r = my.slice();
      for (const c of locked) { const i = r.indexOf(c); if (i >= 0) r.splice(i, 1); } return r; })() : my;
    const out = [], seen = new Set();
    for (const c of tradable) {
      if (seen.has(c)) continue; seen.add(c);
      const rest = my.slice(); rest.splice(rest.indexOf(c), 1);
      let ev = 0, n = 0;
      for (const opp of oppHands) {
        const pool = poolCounts(board, my, opp);
        let total = 0; for (let i = 1; i < 15; i++) total += pool[i];
        if (!total) continue;
        const S = makeSearch(plies);
        let e = 0;
        for (let d = 1; d < 15; d++) {
          if (!pool[d]) continue;
          const hand = rest.concat([d]);
          let best = -Infinity;
          for (const mv of genMoves(board, hand, 0, true)) {
            const v = mv.pts + S.after(board, hand, opp, mv, 0, plies, mv.pts - 1);
            if (v > best) best = v;
          }
          // keine spielbare Karte: Zug ist vorbei, der Gegner muss ziehen
          if (best === -Infinity) best = S.passTurn(board, hand, opp, 0, plies, -1, S.key(board, hand, opp, 0, plies));
          e += (pool[d] / total) * best;
        }
        ev += e; n++;
      }
      if (n) out.push({ card: c, value: ev / n - 1 });
    }
    return out.sort((a, b) => b.value - a.value);
  }

  function sampleOppHands(board, my, oppKnown, n) {
    const need = HAND_MAX - oppKnown.length;
    if (need <= 0) return [oppKnown.slice()];
    const pool = poolCounts(board, my, oppKnown);
    const flat = [];
    for (let c = 1; c < 15; c++) for (let i = 0; i < pool[c]; i++) flat.push(c);
    if (!flat.length) return [oppKnown.slice()];
    // fester Zufall je Stellung: dieselbe Stellung ergibt immer dieselbe Stichprobe (und Empfehlung)
    let seed = 7;
    for (const v of [...board, 99, ...my.slice().sort(), 99, ...oppKnown.slice().sort(), n]) seed = (seed * 31 + v + 1) >>> 0;
    const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
    const hands = [];
    for (let k = 0; k < n; k++) {
      const p = flat.slice(), h = oppKnown.slice();
      for (let i = 0; i < need && p.length; i++) h.push(p.splice(Math.floor(rnd() * p.length), 1)[0]);
      hands.push(h);
    }
    return hands;
  }

  // Stichproben für unbekannte Gegnerkarten (bei großem Horizont weniger, sonst zu langsam)
  function oppHandsFor(board, my, opp, plies) {
    const unknown = HAND_MAX - opp.length;
    return sampleOppHands(board, my, opp, unknown > 0 ? (plies >= 5 ? 4 : plies >= 4 ? 8 : 16) : 1);
  }
  // Tausch mit kürzerem Horizont gleicher Parität rechnen (höchstens 4) und als
  // Unterschied zum besten Zug desselben Horizonts zurückgeben.
  function swapDeltas(board, my, oppHands, plies, locked) {
    const sh = oppHands.length > 4 ? oppHands.slice(0, 4) : oppHands;
    const r = plies <= 3 ? plies : (plies % 2 ? 3 : 4);
    const m = evaluate(board, my, sh, r);
    const base = m.length ? m[0].value : 0;
    return evaluateSwaps(board, my, sh, r, locked).map(s => ({ card: s.card, delta: s.value - base }));
  }

  // „Trade all & end turn“ freiwillig (auch mit spielbaren Karten): Hand abwerfen, 4 neue, Gegner ist dran.
  // Lohnt sich vor allem kurz vor Schluss (Gegner zwingen, ein Feld zu öffnen). Gleicher Horizont wie Tausch.
  function passDelta(board, my, oppHands, plies) {
    const sh = oppHands.length > 4 ? oppHands.slice(0, 4) : oppHands;
    const r = plies <= 3 ? plies : (plies % 2 ? 3 : 4);
    const m = evaluate(board, my, sh, r);
    const base = m.length ? m[0].value : 0;
    let ev = 0;
    for (const opp of sh) {
      const S = makeSearch(r);
      ev += S.passTurn(board, my, opp, 0, r, 0, S.key(board, my, opp, 0, r)) / sh.length;
    }
    return ev - base;
  }
  // Spielstand und Endspiel-Modus für diese Anfrage setzen
  function setContext(req) {
    CTX = { d0: (req.myScore || 0) - (req.oppScore || 0),
      B: req.winAware !== false && emptyCount(req.board) <= req.plies ? WIN_B : 0 };
  }
  function analyse(req) {
    const t0 = Date.now();
    setContext(req);
    const { board, my, opp, plies, swapsLeft } = req;
    const oppHands = req.oppHands || oppHandsFor(board, my, opp, plies);
    const moves = evaluate(board, my, oppHands, plies);
    let swaps = [];
    if (swapsLeft > 0 && my.length) {
      const best = moves.length ? moves[0].value : 0;
      swaps = swapDeltas(board, my, oppHands, plies, req.locked).map(s => withWin({ card: s.card, value: best + s.delta }, null))
        .sort((a, b) => b.value - a.value);
    }
    return { id: req.id, moves, swaps, sampled: oppHands.length > 1 ? oppHands.length : 0, ms: Date.now() - t0, winMode: CTX.B };
  }

  // Worker-Aufträge: "values" (Teil der Wurzelzüge), "swaps" (Tauschwerte) oder komplette Analyse
  function handle(req) {
    if (req.type) setContext(req);
    if (req.type === "values") return { id: req.id, values: evaluateValues(req.board, req.my, req.oppHands, req.plies, req.indices),
      plain: CTX.B ? evaluateValues(req.board, req.my, req.oppHands, req.plies, req.indices, true) : null, winMode: CTX.B };
    if (req.type === "pass") return { id: req.id, delta: passDelta(req.board, req.my, req.oppHands, req.plies) };
    if (req.type === "swaps") return { id: req.id, swaps: swapDeltas(req.board, req.my, req.oppHands, req.plies, req.locked) };
    return analyse(req);
  }

  const api = { J, EMPTY, CARD, JM, JO, slotScore, sevenSlots, genMoves, applyMove, analyse, poolCounts,
    oppHandsFor, finalize, setContext, withWin, emptyCount, WIN_B };
  if (self && typeof self.postMessage === "function" && typeof document === "undefined") {
    self.onmessage = e => self.postMessage(handle(e.data));
  }
  return api;
}
if (typeof window !== "undefined") window.PortauEngine = portauEngine(null);
