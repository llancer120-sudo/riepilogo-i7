/*
  Motore del sito "Riepilogo i7" (versione gratuita, GitHub Pages).

  Fa le stesse cose del cruscotto di claude.ai, così la pagina del Riepilogo i7 gira identica:
  dash.loader, dash.calc, dash.data, dash.draw, dash.onData, dash.colors, dash.setLink.

  I dati li scrive il PC i7 con pubblica.py:
  - dati/dati.cifrati.json  -> riepilogo + salute + frase dell'AI locale, cifrati con la password del sito
  - oppure, se la cifratura è spenta, dati/riepilogo.json e dati/salute.json in chiaro.
  La pagina li ricarica da sola ogni 5 minuti.
*/
(function () {
  'use strict';

  // Quale file usa ogni dato. Tutto il resto viene da riepilogo.json.
  const DA_SALUTE = ['salute', 'salute_storico', 'salute_eventi'];
  // 20/11/2026: la salute del PC i9 la pubblica l'i9 stesso in dati/i9.cifrati.json (stessa password).
  const DA_I9 = ['salute_i9', 'salute_i9_storico'];
  const OGNI_MS = 5 * 60 * 1000;
  const CHIAVE_PW = 'riepilogo-i7-password';

  const loaders = {};   // id -> fn({answer})
  const calcs = {};     // id -> {inputs, fn}
  const draws = [];     // [nome, fn]
  const ascolti = [];   // onData
  let pacchetto = null; // {riepilogo, salute, ai, quando}
  let stato = 'loading';
  let messaggio = '';
  let cache = {};       // id -> risultato già calcolato per questa versione dei dati

  const vuoto = (status, msg) => ({status, data: [], columns: [], message: msg || '', refreshing: false, truncated: false, meta: null});

  function leggi(id) {
    if (cache[id]) return cache[id];
    if (calcs[id]) {
      const c = calcs[id];
      const ingressi = c.inputs.map((i) => leggi(i));
      const brutto = ingressi.find((r) => r.status !== 'ok');
      if (brutto) return {status: brutto.status, data: null, columns: [], message: brutto.message, refreshing: false, truncated: false, meta: null};
      let out;
      try {
        out = c.fn(...ingressi.map((r) => r.data));
      } catch (e) {
        console.error('calc ' + id, e);
        return vuoto('error', String(e));
      }
      const r = {status: 'ok', data: out, columns: Array.isArray(out) && out[0] ? Object.keys(out[0]) : [], message: '', refreshing: false, truncated: false, meta: null};
      cache[id] = r;
      return r;
    }
    if (stato !== 'ok') return vuoto(stato, messaggio);
    const file = DA_SALUTE.includes(id) ? pacchetto.salute : DA_I9.includes(id) ? pacchetto.i9 : pacchetto.riepilogo;
    if (!file) return vuoto('missing', 'File non pubblicato');
    let r;
    try {
      if (loaders[id]) {
        const o = loaders[id].fn({answer: file, text: JSON.stringify(file)}, id) || {};
        const rows = Array.isArray(o) ? o : (o.rows || []);
        r = {status: 'ok', data: rows, columns: o.columns || (rows[0] ? Object.keys(rows[0]) : []), message: '', refreshing: false, truncated: false, meta: null};
      } else {
        const rows = Array.isArray(file[id]) ? file[id] : [];
        r = {status: 'ok', data: rows, columns: rows[0] ? Object.keys(rows[0]) : [], message: '', refreshing: false, truncated: false, meta: null};
      }
    } catch (e) {
      console.error('loader ' + id, e);
      r = vuoto('error', String(e));
    }
    cache[id] = r;
    return r;
  }

  function disegna() {
    ascolti.forEach((fn) => { try { fn(); } catch (e) { console.error('onData', e); } });
    draws.forEach(([nome, fn]) => {
      document.querySelectorAll('[data-draw="' + nome + '"]').forEach((el) => {
        try { fn(el); } catch (e) { console.error('draw ' + nome, e); }
      });
    });
    const ai = document.getElementById('frase-ai');
    if (ai) {
      const a = pacchetto && pacchetto.ai;
      ai.hidden = !(a && a.testo);
      const t = ai.querySelector('[data-ai="testo"]');
      if (t) t.textContent = (a && a.testo) || '';
      const s = ai.querySelector('[data-ai="stato"]');
      if (s) {
        const st = (a && a.stato) || '';
        s.textContent = {ok: 'tutto ok', attenzione: 'da guardare', problema: 'problema'}[st] || st;
        s.className = 'rp-pill ' + ({ok: 'rp-ok', attenzione: 'rp-warn', problema: 'rp-bad'}[st] || 'rp-muted');
        s.hidden = !st;
      }
      const q = ai.querySelector('[data-ai="quando"]');
      if (q) q.textContent = a && a.quando ? ' (controllo delle ' + String(a.quando).slice(11, 16) + ')' : '';
    }
    const box = document.getElementById('controlli');
    if (box) {
      const lista = (pacchetto && pacchetto.controlli) || [];
      box.hidden = !lista.length;
      const dove = box.querySelector('[data-controlli]');
      if (dove) {
        dove.replaceChildren(...lista.map((c) => {
          const el = document.createElement('div');
          el.className = 'rp-st ' + ({ok: 'rp-ok', attenzione: 'rp-warn', problema: 'rp-bad'}[c.stato] || 'rp-muted');
          const dot = document.createElement('span'); dot.className = 'rp-dot';
          const testo = document.createElement('span');
          const n = document.createElement('span'); n.className = 'rp-st-name'; n.textContent = c.nome;
          const w = document.createElement('span'); w.className = 'rp-st-when'; w.textContent = ' · ' + c.ultimo;
          testo.append(n, w);
          el.append(dot, testo);
          return el;
        }));
      }
    }
    disegnaEmergenza();
    disegnaClash();
    controllaEta();
  }

  // ---------- pulsanti di emergenza (18/11/2026): Spegni / Riavvia l'i7 ----------
  // Il comando va su ntfy firmato con la password del sito; sull'i7 lo esegue tools\emergenza\emergenza.py
  // (ogni minuto) con shutdown /f: nessuna domanda sul PC.
  let pwAttuale = null;
  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  // 20/11/2026: anche l'i9. Ogni PC ha il suo canale (i7: dentro i dati dell'i7; i9: dentro dati/i9.cifrati.json)
  // e la sua firma ("emergenza-i7|" o "emergenza-i9|" + password): un comando per un PC non vale per l'altro.
  // Sull'i9 lo esegue emergenza-i9.py (RadarSoldi-i9\emergenza), che gira solo mentre l'i9 è acceso.
  async function mandaComando(azione, topic, esito, pc) {
    pc = pc || 'i7';
    const enc = new TextEncoder();
    const chiaveRaw = await crypto.subtle.digest('SHA-256', enc.encode('emergenza-' + pc + '|' + pwAttuale));
    const chiave = await crypto.subtle.importKey('raw', chiaveRaw, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    const ts = Math.floor(Date.now() / 1000);
    const nonce = hex(crypto.getRandomValues(new Uint8Array(12)));
    const firma = hex(await crypto.subtle.sign('HMAC', chiave, enc.encode(azione + '|' + ts + '|' + nonce)));
    const r = await fetch('https://ntfy.sh/' + encodeURIComponent(topic), {method: 'POST', body: azione + '|' + ts + '|' + nonce + '|' + firma});
    if (!r.ok) throw new Error('ntfy ' + r.status);
    esito.textContent = (azione === 'spegni' ? 'Comando SPEGNI inviato: l\'' + pc + ' si spegne entro 1 minuto.' : 'Comando RIAVVIA inviato: l\'' + pc + ' si riavvia entro 1 minuto.');
  }
  // L'i9 è spento se la sua ultima lettura ha più di 25 minuti: allora i suoi pulsanti non servono.
  function i9Spento() {
    const r = pacchetto && pacchetto.i9 && (pacchetto.i9.salute_i9 || [])[0];
    if (!r || !r.quando) return true;
    return Date.now() - new Date(String(r.quando).replace(' ', 'T')) > 25 * 60 * 1000;
  }
  function rigaEmergenza(pc) {
    const box = document.createElement('div');
    box.id = 'emergenza-' + pc;
    box.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0;';
    const tit = document.createElement('span'); tit.textContent = 'Emergenza ' + pc + ':'; tit.style.fontWeight = '600';
    const esito = document.createElement('span'); esito.className = 'rp-muted'; esito.style.flexBasis = '100%';
    const bottone = (azione, testo, domanda) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = testo; b.dataset.azione = azione;
      b.style.cssText = 'padding:8px 14px;border-radius:8px;border:1px solid var(--color-bad);background:transparent;color:var(--color-bad);font:inherit;font-weight:600;cursor:pointer;';
      b.onclick = async () => {
        if (!confirm(domanda)) return;
        b.disabled = true; esito.textContent = 'Invio…';
        try { await mandaComando(azione, box.dataset.topic, esito, pc); } catch (e) { esito.textContent = 'Comando non inviato (' + (e.message || e) + '): riprova.'; }
        b.disabled = false;
      };
      return b;
    };
    box.append(tit,
      bottone('spegni', 'Spegni PC ' + pc, 'Sei sicuro che vuoi spegnere l\'' + pc + '?\n\nSi spegne entro 1 minuto, chiudendo tutto, e resta spento finché qualcuno non preme il tasto di accensione.'),
      bottone('riavvia', 'Riavvia PC ' + pc, 'Sei sicuro che vuoi riavviare l\'' + pc + '?\n\nSi riavvia entro 1 minuto, chiudendo tutto.'),
      esito);
    return box;
  }
  function disegnaEmergenza() {
    const vecchio = document.getElementById('emergenza');
    if (vecchio && !vecchio.dataset.pc) vecchio.remove();
    const canali = {
      i7: pacchetto && pacchetto.emergenza,
      i9: pacchetto && pacchetto.i9 && pacchetto.i9.emergenza
    };
    let prima = document.getElementById('controlli') || document.getElementById('frase-ai');
    ['i7', 'i9'].forEach((pc) => {
      const em = canali[pc];
      let box = document.getElementById('emergenza-' + pc);
      if (!em || !em.topic || !pwAttuale) { if (box) box.hidden = true; return; }
      if (!box) {
        box = rigaEmergenza(pc);
        if (prima && prima.parentNode) prima.parentNode.insertBefore(box, prima.nextSibling); else document.body.prepend(box);
      }
      prima = box;
      box.dataset.topic = em.topic;
      box.hidden = false;
      if (pc === 'i9') { // spento: pulsanti grigi, tanto non c'è nessuno ad ascoltare
        const spento = i9Spento();
        box.querySelectorAll('button').forEach((b) => { b.disabled = spento; b.style.opacity = spento ? '0.4' : '1'; });
        const es = box.querySelector('.rp-muted');
        if (spento && !es.textContent) es.textContent = 'L\'i9 è spento: i pulsanti funzionano solo quando è acceso.';
        if (!spento && es.textContent.startsWith('L\'i9 è spento')) es.textContent = '';
      }
    });
  }

  // ---------- telecomando del bot Clash (25/12/2026), nella scheda Salute PC i7 ----------
  // Luca: "pulsanti per fermare o dare un periodo di pausa al bot, per 1 villaggio o l'altro o tutti e 2
  // e per cambiare gli attacchi all'ora". Comandi firmati con la chiave a caso che arriva nei dati cifrati (1/1/2027);
  // sull'i7 li esegue progetti\clash-bot\telecomando.py, che risponde nello stesso canale con "stato|{...}".
  let clashStato = null, clashTimer = null, clashUltimoCarico = 0;
  async function mandaClash(azione) {
    const cl = pacchetto && pacchetto.clash;
    if (!cl || !cl.topic || !cl.chiave || !pwAttuale) throw new Error('canale del bot non pronto: ricarica la pagina');
    const enc = new TextEncoder();
    const chiaveRaw = new Uint8Array(cl.chiave.match(/../g).map((x) => parseInt(x, 16)));
    const chiave = await crypto.subtle.importKey('raw', chiaveRaw, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    const ts = Math.floor(Date.now() / 1000);
    const nonce = hex(crypto.getRandomValues(new Uint8Array(12)));
    const firma = hex(await crypto.subtle.sign('HMAC', chiave, enc.encode(azione + '|' + ts + '|' + nonce)));
    // ntfy.sh rifiuta gli invii dalle pagine web: si manda a tutti i server di canale.json, basta che uno risponda.
    // Il PC riconosce il doppione dal numero a caso.
    const esiti = await Promise.allSettled(cl.server.map(async (s) => {
      const r = await fetch('https://' + s + '/' + encodeURIComponent(cl.topic), {method: 'POST', body: azione + '|' + ts + '|' + nonce + '|' + firma, signal: AbortSignal.timeout(12000)});
      if (!r.ok) throw new Error(s + ' ' + r.status);
    }));
    if (!esiti.some((e) => e.status === 'fulfilled')) throw new Error(esiti.map((e) => e.reason && e.reason.message).join(', '));
  }
  async function caricaStatoClash() {
    const cl = pacchetto && pacchetto.clash;
    if (!cl || !cl.topic || !cl.server) return;
    clashUltimoCarico = Date.now();
    await Promise.allSettled(cl.server.map(async (s) => {
      const r = await fetch('https://' + s + '/' + encodeURIComponent(cl.topic) + '/json?poll=1&since=3h', {cache: 'no-store', signal: AbortSignal.timeout(12000)});
      if (!r.ok) return;
      const righe = (await r.text()).split('\n').filter(Boolean);
      for (let i = righe.length - 1; i >= 0; i--) {
        let m; try { m = JSON.parse(righe[i]); } catch (e) { continue; }
        const t = (m.message || '');
        if (!t.startsWith('stato|{')) continue;
        try { const st = JSON.parse(t.slice(6)); if (!clashStato || String(st.quando) >= String(clashStato.quando)) clashStato = st; } catch (e) { /* niente */ }
        break;
      }
    }));
    mostraStatoClash();
  }
  const clashNum = (n) => (n == null ? '—' : Number(n).toLocaleString('it-IT'));
  function mostraStatoClash() {
    const box = document.getElementById('clash-box');
    if (!box) return;
    const s = clashStato;
    const riga = box.querySelector('[data-clash="stato"]');
    const det = box.querySelector('[data-clash="dettagli"]');
    if (!s) { riga.textContent = 'Stato del bot non ancora arrivato (il PC lo manda ogni 20 minuti).'; det.textContent = ''; return; }
    const quando = String(s.quando || '').slice(11, 16);
    const vecchio = s.quando ? (Date.now() - new Date(String(s.quando).replace(' ', 'T'))) > 25 * 60 * 1000 : true;
    let testo, tono;
    if (s.fermo) { testo = 'Fermo'; tono = 'rp-bad'; }
    else if (s.pausa_fino) { testo = 'In pausa fino alle ' + String(s.pausa_fino).slice(11, 16); tono = 'rp-warn'; }
    else if (s.acceso) { testo = 'Acceso'; tono = 'rp-ok'; }
    else { testo = 'Spento'; tono = 'rp-bad'; }
    riga.replaceChildren();
    const pill = document.createElement('span'); pill.className = 'rp-pill ' + tono; pill.textContent = testo;
    const info = document.createElement('span');
    info.textContent = ' · villaggio ' + (s.villaggio === 'entrambi' ? 'tutti e due' : s.villaggio) + ' · ' + (s.attacchi_ora || '—') +
      ' attacchi all\'ora · ' + (s.attacchi_oggi || 0) + ' attacchi oggi' + (s.lavora_12_22_oggi ? ' · oggi lavora anche 12–22' : ' · pausa 12–22') +
      ' · aggiornato alle ' + quando + (vecchio ? ' (vecchio: il telecomando dell\'i7 non risponde?)' : '');
    riga.append(pill, info);
    const r = s.risorse || {};
    det.textContent = 'Oro ' + clashNum(r.oro) + ' · elisir ' + clashNum(r.elisir) + ' · nero ' + clashNum(r.elisir_nero) +
      ' · costruttori liberi ' + (r.costruttori_liberi == null ? '—' : r.costruttori_liberi + '/' + r.costruttori_totali) +
      (s.ultima ? '\nUltima riga: ' + s.ultima : '');
    box.querySelectorAll('button[data-azione]').forEach((b) => {
      const a = b.dataset.azione;
      const attivo = (a === 'villaggio-' + s.villaggio) || (a === 'attacchi-' + s.attacchi_ora) ||
        (a === 'giorno-si' && s.lavora_12_22_oggi) || (a === 'giorno-no' && !s.lavora_12_22_oggi);
      b.style.background = attivo ? 'var(--color-fg)' : 'transparent';
      b.style.color = attivo ? 'var(--color-bg)' : 'var(--color-fg)';
    });
    const esito = box.querySelector('[data-clash="esito"]');
    if (s.esito && esito.dataset.aspetto === '1') { esito.textContent = 'Fatto: ' + s.esito; esito.dataset.aspetto = ''; }
  }
  function costruisciClash() {
    const box = document.createElement('div');
    box.id = 'clash-box';
    box.className = 'rp-card';
    box.style.cssText = 'margin:12px 0 20px;padding:16px;border:1px solid var(--color-border-line);border-radius:10px;background:var(--color-panel);';
    const h = document.createElement('h2'); h.className = 'rp-h2'; h.textContent = 'Bot Clash of Clans'; h.style.marginTop = '0';
    const st = document.createElement('p'); st.dataset.clash = 'stato'; st.style.margin = '6px 0';
    const det = document.createElement('p'); det.dataset.clash = 'dettagli'; det.className = 'rp-sub'; det.style.cssText = 'margin:4px 0 12px;white-space:pre-line;';
    const esito = document.createElement('p'); esito.dataset.clash = 'esito'; esito.className = 'rp-muted'; esito.style.margin = '8px 0 0';
    const premi = async (azione, domanda) => {
      if (domanda && !confirm(domanda)) return;
      esito.textContent = 'Invio…';
      try {
        await mandaClash(azione);
        esito.dataset.aspetto = '1';
        esito.textContent = 'Comando inviato: l\'i7 lo esegue entro un minuto.';
        [8000, 20000, 40000, 70000].forEach((ms) => setTimeout(caricaStatoClash, ms));
      } catch (e) { esito.textContent = 'Comando non inviato (' + (e.message || e) + '): riprova.'; }
    };
    const riga = (titolo, bottoni) => {
      const d = document.createElement('div');
      d.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0;';
      const t = document.createElement('span'); t.textContent = titolo; t.style.cssText = 'font-weight:600;min-width:130px;';
      d.append(t);
      bottoni.forEach(([azione, testo, domanda, colore]) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = testo; b.dataset.azione = azione;
        b.style.cssText = 'padding:8px 14px;border-radius:8px;border:1px solid ' + (colore || 'var(--color-border-line)') +
          ';background:transparent;color:' + (colore || 'var(--color-fg)') + ';font:inherit;font-weight:600;cursor:pointer;';
        b.onclick = () => premi(azione, domanda);
        d.append(b);
      });
      return d;
    };
    const attacchiLibero = document.createElement('span');
    attacchiLibero.style.cssText = 'display:inline-flex;gap:6px;align-items:center;';
    const inp = document.createElement('input'); inp.type = 'number'; inp.min = '1'; inp.max = '40'; inp.placeholder = 'altro';
    inp.style.cssText = 'width:72px;padding:8px;border-radius:8px;border:1px solid var(--color-border-line);background:var(--color-bg);color:var(--color-fg);font:inherit;';
    const ok = document.createElement('button'); ok.type = 'button'; ok.textContent = 'Imposta';
    ok.style.cssText = 'padding:8px 12px;border-radius:8px;border:1px solid var(--color-border-line);background:transparent;color:var(--color-fg);font:inherit;cursor:pointer;';
    ok.onclick = () => { const n = parseInt(inp.value, 10); if (n >= 1 && n <= 40) premi('attacchi-' + n); else esito.textContent = 'Scrivi un numero da 1 a 40.'; };
    attacchiLibero.append(inp, ok);
    const rigaAttacchi = riga('Attacchi all\'ora', [['attacchi-10', '10'], ['attacchi-20', '20'], ['attacchi-30', '30'], ['attacchi-40', '40']]);
    rigaAttacchi.append(attacchiLibero);
    box.append(h, st, det,
      riga('Bot', [['ferma', 'Ferma', 'Fermare il bot?\n\nFinisce l\'attacco in corso e si spegne. Riparte solo quando premi Riparti.', 'var(--color-bad)'],
                   ['riparti', 'Riparti', null, 'var(--color-ok)'], ['stato', 'Aggiorna stato']]),
      riga('Pausa', [['pausa-30', '30 min'], ['pausa-60', '1 ora'], ['pausa-120', '2 ore'], ['pausa-240', '4 ore'], ['pausa-480', '8 ore']]),
      riga('Villaggio', [['villaggio-1', 'Villaggio 1'], ['villaggio-2', 'Villaggio 2'], ['villaggio-entrambi', 'Tutti e due']]),
      rigaAttacchi,
      riga('Fascia 12–22', [['giorno-si', 'Oggi lavora anche 12–22'], ['giorno-no', 'Oggi rispetta la pausa']]),
      esito);
    const nota = document.createElement('p'); nota.className = 'rp-sub'; nota.style.margin = '10px 0 0';
    nota.textContent = 'Villaggio 1 = BARE MINIMUM. Il bot non cambia account da solo: con "Villaggio 2" o "Tutti e due" gioca sul villaggio che trovi aperto in BlueStacks, e se è aperto quello sbagliato aspetta. La pausa e Ferma valgono dopo l\'attacco in corso. Mai gemme.';
    box.append(nota);
    return box;
  }
  function disegnaClash() {
    const cl = pacchetto && pacchetto.clash;
    let box = document.getElementById('clash-box');
    if (!cl || !cl.topic || !pwAttuale) { if (box) box.hidden = true; return; }
    if (!box) {
      const pannello = document.getElementById('salute');
      if (!pannello) return;
      box = costruisciClash();
      const titolo = pannello.querySelector('.rp-h2');
      const dopo = titolo ? titolo.closest('header, div') : null;
      if (dopo && dopo.parentNode === pannello) pannello.insertBefore(box, dopo.nextSibling); else pannello.prepend(box);
    }
    box.hidden = false;
    if (!clashTimer) {
      clashTimer = setInterval(() => {
        const p = document.getElementById('salute');
        if (p && !p.hidden && !document.hidden && Date.now() - clashUltimoCarico > 14000) caricaStatoClash();
      }, 15000);
      caricaStatoClash();
    }
    mostraStatoClash();
  }

  // ---------- esiti della scheda Chiamate (19/11/2026): ✓ / ✗ e note ----------
  // Cifrati con AES-GCM (chiave SHA256("chiamate-i7|" + password del sito)) e mandati su ntfy, nel canale segreto
  // che arriva solo dentro i dati cifrati. Sull'i7 li legge tools\chiamate\esiti.py ogni 5 minuti.
  window.rpEsitoChiamata = async (id, esito, note) => {
    const ch = pacchetto && pacchetto.chiamate;
    if (!ch || !ch.topic || !pwAttuale) throw new Error('canale delle chiamate non pronto: ricarica la pagina');
    const enc = new TextEncoder();
    const chiave = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('chiamate-i7|' + pwAttuale)), 'AES-GCM', false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const corpo = JSON.stringify({id: String(id), esito, note: String(note || ''), ts: Math.floor(Date.now() / 1000), nonce: hex(crypto.getRandomValues(new Uint8Array(12)))});
    const cifrato = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, chiave, enc.encode(corpo));
    const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
    const r = await fetch('https://ntfy.sh/' + encodeURIComponent(ch.topic), {method: 'POST', body: 'chiamata|' + b64(iv) + '|' + b64(cifrato)});
    if (!r.ok) throw new Error('ntfy ' + r.status);
  };

  // Avviso se l'i7 smette di pubblicare: la pagina non mostra mai dati vecchi senza dirlo.
  const MAX_MIN = 45;
  let pubblicato = null;
  function controllaEta() {
    const av = document.getElementById('avviso-vecchio');
    if (!av) return;
    const t = av.querySelector('[data-avviso]');
    let msg = '';
    if (stato === 'error') {
      msg = 'Non riesco a leggere i dati pubblicati dall\'i7 (' + messaggio + '). Se dura, controlla l\'attività "Sito gratis" sull\'i7.';
    } else if (pubblicato) {
      const min = (Date.now() - pubblicato.getTime()) / 60000;
      if (min > MAX_MIN) {
        const quanto = min < 120 ? Math.round(min) + ' minuti' : min < 2880 ? Math.round(min / 60) + ' ore' : Math.round(min / 1440) + ' giorni';
        msg = 'L\'i7 non pubblica da ' + quanto + ': i dati qui sotto sono vecchi. Controlla che il PC sia acceso e che l\'attività "Sito gratis" giri.';
      }
    }
    av.hidden = !msg;
    if (t) t.textContent = msg;
  }
  setInterval(controllaEta, 60000);

  window.dash = {
    loader(id, o) { loaders[id] = o; },
    calc(id, o) { calcs[id] = o; },
    data: leggi,
    draw(nome, fn) { draws.push([nome, fn]); },
    onData(fn) { ascolti.push(fn); try { fn(); } catch (e) { /* prima dei dati */ } },
    colors: ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)'],
    setLink(id) { try { history.replaceState(null, '', '#' + id); } catch (e) { location.hash = id; } },
    refresh() { carica(); },
    // 20/11/2026: ridisegna senza ricaricare, per i grafici di una scheda appena aperta (prima era nascosta: larghezza 0)
    ridisegna() { disegna(); },
    params() { return {}; },
    setParams() {},
    resetParams() {}
  };

  // ---------- cifratura (AES-GCM, chiave da password con PBKDF2) ----------
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  async function decifra(busta, password) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    const chiave = await crypto.subtle.deriveKey(
      {name: 'PBKDF2', salt: b64(busta.sale), iterations: busta.giri, hash: 'SHA-256'},
      base, {name: 'AES-GCM', length: 256}, false, ['decrypt']);
    const chiaro = await crypto.subtle.decrypt({name: 'AES-GCM', iv: b64(busta.iv)}, chiave, b64(busta.dati));
    return JSON.parse(new TextDecoder().decode(chiaro));
  }

  const pwSalvata = () => { try { return localStorage.getItem(CHIAVE_PW) || sessionStorage.getItem(CHIAVE_PW); } catch (e) { return null; } };
  const salvaPw = (pw, ricorda) => {
    try { (ricorda ? localStorage : sessionStorage).setItem(CHIAVE_PW, pw); } catch (e) { /* niente memoria: la chiede di nuovo */ }
  };
  const dimenticaPw = () => { try { localStorage.removeItem(CHIAVE_PW); sessionStorage.removeItem(CHIAVE_PW); } catch (e) { /* niente */ } };
  window.rpEsci = () => { dimenticaPw(); location.reload(); };

  function chiediPassword(errore) {
    return new Promise((ok) => {
      const box = document.getElementById('accesso');
      const form = document.getElementById('accesso-form');
      const campo = document.getElementById('accesso-pw');
      const err = document.getElementById('accesso-errore');
      box.hidden = false;
      err.hidden = !errore;
      campo.value = '';
      campo.focus();
      form.onsubmit = (ev) => {
        ev.preventDefault();
        const pw = campo.value;
        if (!pw) return;
        box.hidden = true;
        ok({pw, ricorda: document.getElementById('accesso-ricorda').checked});
      };
    });
  }

  async function prendi(url) {
    const r = await fetch(url + '?t=' + Date.now(), {cache: 'no-store'});
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.http = r.status; throw e; }
    return r.json();
  }

  let ultimaVersione = null;

  async function carica() {
    try {
      let nuovo;
      let busta = null;
      try { busta = await prendi('dati/dati.cifrati.json'); } catch (e) { if (e.http !== 404) throw e; }
      let bustaI9 = null; // facoltativa: l'i9 la pubblica solo quando è acceso
      try { bustaI9 = await prendi('dati/i9.cifrati.json'); } catch (e) { /* manca o non leggibile: niente dati i9 */ }
      if (busta) {
        if (busta.pubblicato) { const d = new Date(busta.pubblicato); if (!isNaN(d)) pubblicato = d; }
        const versione = (busta.versione || '') + '|' + ((bustaI9 && bustaI9.versione) || '');
        if (busta.versione && versione === ultimaVersione) { controllaEta(); return; }
        let pw = pwSalvata();
        let sbagliata = false;
        for (;;) {
          if (!pw) {
            const r = await chiediPassword(sbagliata);
            pw = r.pw;
            try { nuovo = await decifra(busta, pw); salvaPw(pw, r.ricorda); break; } catch (e) { pw = null; sbagliata = true; continue; }
          }
          try { nuovo = await decifra(busta, pw); break; } catch (e) { dimenticaPw(); pw = null; sbagliata = true; }
        }
        pwAttuale = pw;
        ultimaVersione = busta.versione ? versione : null;
        nuovo.i9 = null;
        if (bustaI9) { try { nuovo.i9 = await decifra(bustaI9, pw); } catch (e) { console.error('Dati i9 non decifrati', e); } }
      } else {
        const [riepilogo, salute] = await Promise.all([
          prendi('dati/riepilogo.json'),
          prendi('dati/salute.json').catch(() => null)
        ]);
        let extra = {};
        try { extra = await prendi('dati/ai.json') || {}; } catch (e) { /* facoltativo */ }
        nuovo = {riepilogo, salute, ai: extra.ai || null, controlli: extra.controlli || [], giri: extra.giri || null, i9: null};
      }
      pacchetto = nuovo;
      stato = 'ok';
      messaggio = '';
    } catch (e) {
      console.error('Dati non caricati', e);
      if (stato !== 'ok') { stato = 'error'; messaggio = String(e.message || e); }
    }
    cache = {};
    disegna();
  }

  let attesa = null;
  let larghezza = 0;
  window.addEventListener('resize', () => {
    if (window.innerWidth === larghezza) return;
    larghezza = window.innerWidth;
    clearTimeout(attesa);
    attesa = setTimeout(disegna, 150);
  });

  // ---------- pulsante "Installa app" (19/11/2026) ----------
  // Android/Chrome/Edge: usa la finestra di installazione del browser (beforeinstallprompt).
  // iPhone/iPad e browser senza quella finestra: mostra in due righe come aggiungerla alla schermata Home.
  // Sparisce quando la pagina è già aperta come app.
  let richiestaInstall = null;
  const giaApp = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  function pulsanteInstalla() {
    if (giaApp() || document.getElementById('installa')) return;
    const box = document.createElement('div');
    box.id = 'installa';
    box.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0;';
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = 'Installa app';
    b.style.cssText = 'padding:8px 14px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer;';
    const aiuto = document.createElement('span');
    aiuto.className = 'rp-muted'; aiuto.style.flexBasis = '100%'; aiuto.hidden = true;
    b.onclick = async () => {
      if (richiestaInstall) {
        richiestaInstall.prompt();
        try { const r = await richiestaInstall.userChoice; if (r && r.outcome === 'accepted') box.remove(); } catch (e) { /* niente */ }
        richiestaInstall = null;
        return;
      }
      const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      aiuto.textContent = ios
        ? 'Su iPhone: apri questa pagina in Safari, tocca il tasto Condividi (il quadrato con la freccia in su) e poi "Aggiungi alla schermata Home".'
        : 'Apri il menu del browser (i tre puntini ⋮) e scegli "Installa app" oppure "Aggiungi a schermata Home". In Chrome compare dopo qualche secondo sulla pagina.';
      aiuto.hidden = false;
    };
    box.append(b, aiuto);
    const tit = document.querySelector('#intestazione .rp-title');
    if (tit && tit.parentNode) tit.parentNode.insertBefore(box, tit.nextSibling); else document.body.prepend(box);
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); richiestaInstall = e; pulsanteInstalla(); });
  window.addEventListener('appinstalled', () => { const x = document.getElementById('installa'); if (x) x.remove(); });

  window.rpAvvia = () => {
    // App installabile sul telefono (come Allenamento): funziona anche senza rete con gli ultimi dati.
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* va lo stesso, solo senza offline */ });
    pulsanteInstalla();
    larghezza = window.innerWidth;
    disegna();          // prima i segnaposto "—"
    carica();
    setInterval(carica, OGNI_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) carica(); });
  };
})();
