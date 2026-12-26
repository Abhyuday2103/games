// Notes are encrypted in the browser with the code after # in the link, then kept as retained
// messages on several public MQTT brokers at once. The brokers only see scrambled text.
// Every phone also keeps the scrambled notes and puts back any that a broker has lost.
(() => {
  const $ = (id) => document.getElementById(id);
  const BROKERS = window.GIFT_BROKERS || ['wss://broker.hivemq.com:8884/mqtt', 'wss://public:public@public.cloud.shiftr.io', 'wss://test.mosquitto.org:8081/mqtt'];
  const enc = new TextEncoder(), dec = new TextDecoder();
  const notes = new Map(), gone = new Set();
  const raw = new Map(), clients = [];
  let topic, key, synced = false, asked = null, last = null;

  const b64 = (u8) => btoa(String.fromCharCode(...u8));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const rid = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => 'abcdefghjkmnpqrstuvwxyz234567890'[b % 32]).join('');
  const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; return e; };
  const fail = (msg) => { $('err').textContent = msg || ''; $('err').hidden = !msg; };

  async function setup(code) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode('gift-topic:' + code)));
    topic = 'gifthunt/' + [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveKey']);
    key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('gift-hunt'), iterations: 100000 },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  const seal = async (obj) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
    return b64(iv) + '.' + b64(ct);
  };

  function keep(id, body) {
    raw.set(id, body);
    try { localStorage.setItem(topic, JSON.stringify([...raw])); } catch { /* private window */ }
  }

  // Goes to every broker; good as soon as one confirms. The rest are queued until they connect.
  async function post(id, obj) {
    const body = await seal(obj);
    await new Promise((ok, no) => {
      const t = setTimeout(() => no(new Error('timeout')), 12000);
      for (const c of clients) c.publish(topic + '/' + id, body, { qos: 1, retain: true }, (e) => { if (!e) { clearTimeout(t); ok(); } });
    });
    keep(id, body);
  }

  async function take(id, body) {
    try {
      const [iv, ct] = body.split('.');
      const o = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct))));
      if (o.del) gone.add(id);
      else if (typeof o.to === 'string' && typeof o.text === 'string') notes.set(id, { id, to: o.to, text: o.text });
      else return;
      if (o.del || !gone.has(id)) keep(id, body);
    } catch { /* not one of ours */ }
  }

  function listen() {
    for (const url of BROKERS) {
      const c = mqtt.connect(url, { clientId: 'gh' + rid(16), reconnectPeriod: 3000, connectTimeout: 10000, resubscribe: false });
      const has = new Set();
      clients.push(c);
      c.on('error', () => {});
      c.on('connect', () => {
        has.clear();
        c.subscribe(topic + '/+', { qos: 1 }, (e) => {
          if (e) return;
          setTimeout(() => { synced = true; if (asked !== null) show(); }, 1500);
          setTimeout(() => {
            if (c.connected) for (const [id, body] of raw) if (!has.has(id)) c.publish(topic + '/' + id, body, { qos: 1, retain: true });
          }, 5000);
        });
      });
      c.on('message', async (t, m) => {
        const id = t.slice(topic.length + 1);
        has.add(id);
        await take(id, m.toString());
        if (asked !== null) show();
      });
    }
  }

  const live = () => [...notes.values()].filter((n) => !gone.has(n.id));

  function show() {
    const out = $('out'), all = live(), mine = all.filter((n) => norm(n.to) === asked);
    out.replaceChildren();
    if (mine.length || synced) fail();
    if (mine.length) {
      out.append(el('p', 'note', mine.length > 1 ? 'You have ' + mine.length + ' gifts.' : 'Your secret Santa says:'));
      for (const n of mine) out.append(el('div', 'hint', n.text));
      return;
    }
    if (!synced) { out.append(el('p', 'note', 'Checking...')); return; }
    out.append(el('p', 'note', 'Nothing under that name yet. Keep this open and it will show up here.'));
    const names = new Map(all.map((n) => [norm(n.to), n.to]));
    if (names.size) {
      out.append(el('p', 'note', 'Spelled differently? These names have a gift waiting:'));
      const c = el('div', 'chips', '');
      for (const [k, name] of names) {
        const b = el('button', 'quiet', name); b.type = 'button';
        b.onclick = () => { $('me').value = name; asked = k; show(); };
        c.append(b);
      }
      out.append(c);
    }
  }

  function view(v) {
    fail();
    $('find').hidden = v !== 'find'; $('hide').hidden = v !== 'hide'; $('sent').hidden = v !== 'sent';
    $('tFind').setAttribute('aria-pressed', v === 'find'); $('tHide').setAttribute('aria-pressed', v !== 'find');
    // Phones get passed around: leaving a tab clears what was on it.
    asked = null; $('me').value = ''; $('out').replaceChildren();
  }

  $('tFind').onclick = () => { last = null; view('find'); };
  $('tHide').onclick = () => { last = null; view('hide'); };
  $('again').onclick = () => { last = null; view('find'); };

  $('me').oninput = () => { asked = null; $('out').replaceChildren(); };
  $('find').onsubmit = (e) => {
    e.preventDefault(); fail();
    asked = norm($('me').value) || null;
    if (asked === null) return;
    show();
    setTimeout(() => {
      if (asked !== null && !synced && !live().length) { $('out').replaceChildren(); fail('Still trying to connect. Check your internet, or turn off any VPN.'); }
    }, 12000);
  };

  $('hide').onsubmit = async (e) => {
    e.preventDefault(); fail();
    const to = $('to').value.trim(), text = $('txt').value.trim();
    if (!norm(to) || !text) { fail('Add a name and where to look.'); return; }
    $('send').disabled = true;
    try {
      const n = { id: rid(12), to, text };
      await post(n.id, { to, text }); notes.set(n.id, n);
      $('to').value = $('txt').value = '';
      view('sent'); last = n; $('sentTo').textContent = 'Sent to ' + to;
    } catch { fail('That did not send. Your note is still here, try again.'); }
    $('send').disabled = false;
  };

  $('undo').onclick = async () => {
    const n = last; if (!n) return;
    $('undo').disabled = true;
    try { await post(n.id, { del: 1 }); gone.add(n.id); last = null; view('hide'); $('to').value = n.to; $('txt').value = n.text; }
    catch { fail('Could not take it back. Try again.'); }
    $('undo').disabled = false;
  };

  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); $('copy').textContent = 'Link copied'; }
    catch { $('copy').textContent = 'Copy it from the address bar'; }
    setTimeout(() => { $('copy').textContent = 'Copy the link'; }, 2500);
  };

  async function boot() {
    const code = location.hash.slice(1);
    const ok = /^[a-z0-9]{12,}$/.test(code);
    $('start').hidden = ok; $('app').hidden = $('share').hidden = !ok;
    if (!ok) return;
    await setup(code);
    if (window.qrcode) { const q = qrcode(0, 'M'); q.addData(location.href); q.make(); $('qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); }
    else $('qr').hidden = true;
    let old = [];
    try { old = JSON.parse(localStorage.getItem(topic)) || []; } catch { /* nothing saved */ }
    for (const [id, body] of old) await take(id, body);
    listen();
  }
  $('new').onclick = () => { location.hash = rid(16); };
  addEventListener('hashchange', () => location.reload());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) for (const c of clients) if (!c.connected) c.reconnect(); });
  boot();
})();
