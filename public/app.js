const $ = (id) => document.getElementById(id);
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- The orb: a shell of hash characters around a key ---------- */
const orb = (() => {
  const cv = $('orb'), cx = cv.getContext('2d'), HEX = '0123456789abcdef';
  const N = innerWidth < 680 ? 620 : 1100, pts = [];
  for (let i = 0; i < N; i++) {
    const y = 1 - (2 * (i + 0.5)) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963;
    pts.push({ x: Math.cos(a) * r, y, z: Math.sin(a) * r, c: HEX[(Math.random() * 16) | 0], s: Math.random(), px: 0, py: 0, zz: 0, al: 0 });
  }
  const MODES = {
    idle:    { open: 0, seal: 0, speed: 0.14, col: [245, 245, 247], core: 0.16, key: 0, churn: 1, pulse: 0 },
    scan:    { open: 0.1, seal: 0, speed: 2.6, col: [41, 151, 255], core: 0.8, key: 0, churn: 24, pulse: 1 },
    exposed: { open: 1, seal: 0, speed: 0.1, col: [255, 69, 58], core: 1, key: 1, churn: 1, pulse: 0 },
    safe:    { open: 0, seal: 1, speed: 0.07, col: [48, 209, 88], core: 0, key: 0, churn: 0.4, pulse: 0 },
    neutral: { open: 0, seal: 0.4, speed: 0.05, col: [134, 134, 139], core: 0, key: 0, churn: 0.3, pulse: 0 },
  };
  const S = { open: 0, seal: 0, speed: 0.14, col: [245, 245, 247], core: 0.16, key: 0, churn: 1, pulse: 0, rot: 0.6, tx: 0, ty: 0, mx: 0, my: 0, cxp: 0, cyp: 0, R: 0 };
  let T = MODES.idle, W = 0, H = 0, dpr = 1, last = 0;

  function size() { dpr = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; }
  function draw(now) {
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now;
    const k = REDUCED ? 1 : 1 - Math.exp(-dt * 2.6);
    for (const p of ['open', 'seal', 'speed', 'core', 'key', 'churn', 'pulse']) S[p] += (T[p] - S[p]) * k;
    for (let i = 0; i < 3; i++) S.col[i] += (T.col[i] - S.col[i]) * k;
    S.tx += (S.mx - S.tx) * k; S.ty += (S.my - S.ty) * k;
    S.rot += S.speed * dt;

    const box = $('space').getBoundingClientRect();
    const tcx = box.left + box.width / 2, tcy = box.top + box.height / 2, tR = Math.min(box.height * 0.44, box.width * 0.4);
    if (!S.R) { S.cxp = tcx; S.cyp = tcy; S.R = tR; }
    S.cxp += (tcx - S.cxp) * k; S.cyp += (tcy - S.cyp) * k; S.R += (tR - S.R) * k;
    // while checking, the orb breathes so it is obvious something is happening
    const R = S.R * (1 - 0.1 * S.seal) * (1 + (REDUCED ? 0 : 0.1 * S.pulse * Math.sin(now / 240)));

    for (let n = Math.ceil(N * 0.006 * S.churn); n > 0; n--) pts[(Math.random() * N) | 0].c = HEX[(Math.random() * 16) | 0];

    const ry = S.rot + S.tx * 0.5, rx = -0.3 + S.ty * 0.35;
    const cy = Math.cos(ry), sy = Math.sin(ry), cX = Math.cos(rx), sX = Math.sin(rx);
    for (const p of pts) {
      const x1 = p.x * cy + p.z * sy, z1 = p.z * cy - p.x * sy;
      const y1 = p.y * cX - z1 * sX, z2 = z1 * cX + p.y * sX;
      const f = 1 + S.open * p.s * p.s * 2.4;
      const persp = 2.4 / (2.4 - z2 * 0.55);
      p.px = S.cxp + x1 * R * f * persp; p.py = S.cyp + y1 * R * f * persp; p.zz = z2;
      const depth = (z2 + 1) / 2;
      p.al = (0.1 + 0.8 * depth * depth + 0.25 * S.seal * depth) * (1 - S.open * p.s * 0.92);
    }

    cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.clearRect(0, 0, W, H);
    const rgb = `${S.col[0] | 0},${S.col[1] | 0},${S.col[2] | 0}`;
    cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillStyle = `rgb(${rgb})`;
    const base = Math.max(8, R * 0.075);
    const layer = (lo, hi, scale) => {
      cx.font = `500 ${(base * scale).toFixed(1)}px ui-monospace, Menlo, monospace`;
      for (const p of pts) if (p.zz >= lo && p.zz < hi && p.al > 0.02) { cx.globalAlpha = Math.min(1, p.al); cx.fillText(p.c, p.px, p.py); }
    };
    layer(-2, -0.5, 0.72); layer(-0.5, 0, 0.86);

    // scan rings radiating out while a check is running
    if (S.pulse > 0.02 && !REDUCED) {
      cx.strokeStyle = `rgb(${rgb})`; cx.lineWidth = 1.5;
      for (const off of [0, 0.5]) {
        const ph = (now / 1300 + off) % 1;
        cx.globalAlpha = (1 - ph) * 0.55 * S.pulse;
        cx.beginPath(); cx.arc(S.cxp, S.cyp, S.R * (1.05 + 1.1 * ph), 0, 6.2832); cx.stroke();
      }
    }

    // the key at the core
    const pulse = REDUCED ? 1 : 0.86 + 0.14 * Math.sin(now / 420);
    if (S.core > 0.01) {
      const cr = R * (0.75 + 0.9 * S.open) * pulse;
      const g = cx.createRadialGradient(S.cxp, S.cyp, 0, S.cxp, S.cyp, cr);
      g.addColorStop(0, `rgba(${rgb},${0.55 * S.core})`); g.addColorStop(0.35, `rgba(${rgb},${0.18 * S.core})`); g.addColorStop(1, `rgba(${rgb},0)`);
      cx.globalAlpha = 1; cx.fillStyle = g; cx.beginPath(); cx.arc(S.cxp, S.cyp, cr, 0, 6.2832); cx.fill();
    }
    if (S.key > 0.02) {
      const u = R * 0.2;
      cx.save(); cx.translate(S.cxp, S.cyp); cx.rotate(-0.7854 + S.tx * 0.2); cx.globalAlpha = S.key;
      cx.strokeStyle = '#fff'; cx.lineWidth = u * 0.3; cx.lineCap = 'round'; cx.lineJoin = 'round';
      cx.shadowColor = `rgb(${rgb})`; cx.shadowBlur = u * 1.6;
      cx.beginPath(); cx.arc(-u * 1.25, 0, u * 0.72, 0, 6.2832); cx.stroke();
      cx.beginPath(); cx.moveTo(-u * 0.5, 0); cx.lineTo(u * 2, 0); cx.moveTo(u * 1.2, 0); cx.lineTo(u * 1.2, u * 0.62); cx.moveTo(u * 2, 0); cx.lineTo(u * 2, u * 0.78); cx.stroke();
      cx.restore();
    }
    cx.fillStyle = `rgb(${rgb})`;
    layer(0, 0.5, 1); layer(0.5, 2, 1.16);
    cx.globalAlpha = 1;
    if (!REDUCED) requestAnimationFrame(draw);
  }

  size(); addEventListener('resize', () => { size(); if (REDUCED) draw(performance.now()); });
  addEventListener('pointermove', (e) => { S.mx = e.clientX / innerWidth - 0.5; S.my = e.clientY / innerHeight - 0.5; });
  requestAnimationFrame(draw);
  return (mode) => { T = MODES[mode] || MODES.idle; if (REDUCED) requestAnimationFrame(draw); };
})();

/* ---------- Copy ---------- */
const TYPES = { p2pk: 'Bitcoin pay-to-public-key', p2ms: 'Bitcoin bare multisig', p2tr: 'Bitcoin Taproot', p2pkh: 'Bitcoin legacy address', p2wpkh: 'Bitcoin SegWit address', p2sh: 'Bitcoin script address', p2wsh: 'Bitcoin SegWit script address', p2mr: 'Bitcoin P2MR address', eoa: 'wallet', contract: 'smart contract' };
const NETS = { 'eth-mainnet': 'Ethereum', 'base-mainnet': 'Base', 'arb-mainnet': 'Arbitrum', 'opt-mainnet': 'Optimism', 'polygon-mainnet': 'Polygon' };
const WHY = {
  PUBKEY_IN_OUTPUT: `The public key is written into the output itself. It has been readable by anyone since the day it was funded.`,
  TAPROOT_OUTPUT_KEY: `A Taproot address is a public key. It is visible for as long as funds sit here.`,
  ADDRESS_REUSE: `This address has sent before, which made its key public. Funds are still sitting behind that same key.`,
  KEY_REUSE: `This address has never sent, but the same key was made public somewhere else on the chain.`,
  HAS_SIGNED_TX: `This wallet has sent a transaction, and every signature reveals its public key. One key controls it on every EVM chain.`,
  SIGNED_ON_OTHER_CHAIN: `This wallet has never sent on this chain, but it has on another. It is the same key everywhere, so it is exposed here too.`,
  NO_FUNDS: `There are no funds behind this address right now.`,
  NEVER_SPENT: `This address has never sent. Only a hash of its key is on-chain, and a hash can't be reversed.`,
  NEVER_SIGNED: `This wallet has never sent a transaction on any chain we check, so its public key has never appeared on-chain.`,
  NOT_EXPOSED_AT_REST: `This format commits to a script tree by hash. No public key is visible while funds sit here.`,
  OWNER_ANALYSIS_NOT_SUPPORTED: `This is a contract, not a key. Its exposure depends on the keys of whoever controls it, which this version does not inspect.`,
};
const NEXT = {
  SWEEP_TO_FRESH_ADDRESS: `<b>No rush:</b> nothing can exploit this today. When you are ready, move the funds to a brand-new address starting with bc1q that has never sent.`,
  MIGRATE_TO_SMART_ACCOUNT: `<b>No rush:</b> nothing can exploit this today. The long-term fix is a smart wallet, where the signing key can be swapped without changing your address.`,
  MONITOR: `<b>Keep it that way:</b> the key goes public the first time this address sends, so when you do, move everything out in one go.`,
  NONE: `Nothing to do.`,
};
const STEPS = ['Reading the chain', 'Checking the spend history', 'Looking for a revealed key', 'Pricing what sits behind it'];
const usd = (n) => n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : '$' + Math.round(n).toLocaleString('en-US');
const short = (a) => a.length > 44 ? a.slice(0, 18) + '...' + a.slice(-14) : a;

function countUp(el, to, fmt) {
  if (REDUCED || !to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 1100;
  const tick = (now) => { const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 4); el.textContent = fmt(to * e); if (p < 1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}

/* ---------- Flow ---------- */
let last = null, current = null, timer = null;

// One key controls a wallet on every EVM chain, so the per-chain results become one answer.
function combine(list) {
  const ok = list.filter((r) => !r.error);
  if (!ok.length) return list[0];
  const total = ok.reduce((s, r) => s + r.balanceUsd, 0), wallets = ok.filter((r) => r.addressType !== 'contract');
  if (!wallets.length) return { ...ok[0], balanceUsd: total, multi: { signed: [], total: ok.length } };
  const signed = wallets.filter((r) => r.reason === 'HAS_SIGNED_TX'), exposed = wallets.some((r) => r.exposed === true);
  const firsts = signed.map((r) => r.firstExposedAt).filter(Boolean).sort();
  return {
    ...wallets[0], network: 'eth-mainnet', addressType: 'eoa', exposed, reason: exposed ? 'HAS_SIGNED_TX' : 'NEVER_SIGNED',
    firstExposedAt: firsts[0] || null, balanceUsd: total, riskScore: Math.max(...wallets.map((r) => r.riskScore)), exposedUtxos: null,
    recommendation: exposed ? 'MIGRATE_TO_SMART_ACCOUNT' : total > 0 ? 'MONITOR' : 'NONE',
    multi: { signed: signed.map((r) => NETS[r.network]), total: ok.length },
  };
}
const say = (msg, err, busy) => { $('status').textContent = msg; $('status').classList.toggle('err', !!err); $('status').classList.toggle('busy', !!busy); };

$('addr').addEventListener('input', () => say(''));
$('chips').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $('addr').value = b.dataset.a; $('addr').dispatchEvent(new Event('input')); $('f').requestSubmit(); });

$('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const address = $('addr').value.trim(); if (!address) { $('addr').focus(); return; }
  if (address.startsWith('0x') && !/^0x[0-9a-fA-F]{40}$/.test(address)) { say('An EVM address is 0x followed by 40 characters. This one is a different length.', true); return; }
  const evm = address.startsWith('0x');
  const addresses = evm ? Object.keys(NETS).map((network) => ({ network, address })) : [{ network: 'btc-mainnet', address }];
  $('go').disabled = true; $('go').textContent = 'Checking'; document.body.dataset.state = 'scan'; orb('scan');
  let i = 0; say(STEPS[0], false, true); timer = setInterval(() => { i = Math.min(i + 1, STEPS.length - 1); say(STEPS[i], false, true); }, 1500);
  try {
    const started = performance.now();
    const r = await fetch('/v1/quantum/exposure', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ addresses }) });
    const j = await r.json(); last = j;
    if (j.error) throw new Error(j.error.message);
    const res = evm ? combine(j.results) : j.results[0];
    if (res.error) throw new Error(res.error.code === 'INVALID_ADDRESS' ? `That address isn't valid. Check for a missing or mistyped character.` : `The chain data source didn't answer. Check again in a moment.`);
    const wait = 900 - (performance.now() - started); if (wait > 0 && !REDUCED) await new Promise((ok) => setTimeout(ok, wait));
    clearInterval(timer); say(''); render(res, j.metadata);
  } catch (err) { clearInterval(timer); document.body.dataset.state = 'idle'; orb('idle'); say(err.message || 'Something went wrong. Check again in a moment.', true); }
  finally { $('go').disabled = false; $('go').textContent = 'Check'; }
});

function render(r, meta) {
  current = r;
  const state = r.exposed === true ? 'exposed' : r.exposed === false ? 'safe' : 'neutral';
  document.documentElement.style.setProperty('--accent', { exposed: '#ff453a', safe: '#30d158', neutral: '#f5f5f7' }[state]);
  document.body.dataset.state = state; document.body.classList.add('has-result'); orb(state);

  const kind = r.multi ? (r.addressType === 'contract' ? 'Smart contract' : 'EVM wallet') : TYPES[r.addressType] || r.addressType;
  $('r-who').innerHTML = '<b></b><span></span>'; $('r-who').firstChild.textContent = kind.charAt(0).toUpperCase() + kind.slice(1); $('r-who').lastChild.textContent = short(r.address);
  const v = $('r-verdict'); v.style.animation = 'none'; void v.offsetWidth; v.style.animation = '';
  v.textContent = state === 'exposed' ? 'Exposed.' : state === 'neutral' ? 'Not analyzed.' : r.reason === 'NO_FUNDS' ? 'Nothing at risk.' : r.reason === 'NOT_EXPOSED_AT_REST' ? 'Not exposed.' : 'Not exposed. Yet.';
  $('r-why').textContent = WHY[r.reason] || '';

  $('r-vlabel').textContent = state === 'exposed' ? 'Value at risk' : 'Balance';
  countUp($('r-value'), r.balanceUsd, usd);
  countUp($('r-score'), r.riskScore, (n) => String(Math.round(n)));
  $('r-since').textContent = r.firstExposedAt ? new Date(r.firstExposedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short' }) : state === 'exposed' ? 'Unknown' : 'Never';
  if (r.multi) { $('r-xlabel').textContent = 'Has sent on'; $('r-extra').textContent = r.multi.signed.length + ' of ' + r.multi.total + ' chains'; }
  else { $('r-xlabel').textContent = 'Exposed deposits'; $('r-extra').textContent = (r.exposedUtxos || 0).toLocaleString('en-US'); }
  $('r-next').innerHTML = NEXT[r.recommendation] || '';

  const h = meta.blockHeights[r.network];
  $('meta').textContent = (r.multi ? 'Checked on ' + r.multi.total + ' EVM chains' : 'Read at block ' + (h ? h.toLocaleString('en-US') : 'unknown')) + '. Confirmed chain data only.';
  $('json').hidden = false;
  history.replaceState(null, '', '?a=' + encodeURIComponent(r.address));
}

$('again').onclick = () => {
  document.body.classList.remove('has-result'); document.body.dataset.state = 'idle'; orb('idle');
  $('addr').value = ''; $('json').hidden = true; current = null;
  $('meta').textContent = 'Bitcoin, Ethereum, Base, Arbitrum, Optimism and Polygon. Free, nothing to connect.';
  history.replaceState(null, '', location.pathname); $('addr').focus();
};

/* ---------- Post on X ----------
   Famous wallets link straight to their result. A visitor's own address is never put in the post. */
const FAMOUS = {
  '04678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5f': `Satoshi's genesis key`,
  '1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF': 'The 79,957 BTC that never moved',
  'bc1qgdjqv0av3q56jvd82tkdjpy7gdp9ut8tlqmgrpmv24sq90ecnvqqjwvw97': 'One of the biggest exchange vaults on Bitcoin',
  '0xd8da6bf26964af9d7eed9e03e53415d37aa96045': 'vitalik.eth',
};
function postText(r) {
  const who = FAMOUS[r.address], money = usd(r.balanceUsd);
  const hook = `A quantum computer could break a public key. It can't reverse a hash.`;
  const since = r.firstExposedAt ? ' since ' + new Date(r.firstExposedAt).getFullYear() : '';
  if (who && r.exposed === true) return `${who}: public key EXPOSED on-chain${since}. ${money} sitting behind it.\n\n${hook}\n\nCheck any wallet:`;
  if (who && r.exposed === false) return `${who}: ${money}, and the public key has never appeared on-chain. Not exposed at rest.\n\n${hook}\n\nCheck any wallet:`;
  if (r.exposed === true) return `Just checked my wallet. My public key is exposed on-chain.\n\n${hook}\n\nMoving to a fresh key. Check yours before you need to:`;
  if (r.exposed === false && r.reason !== 'NO_FUNDS') return `My wallet's public key has never appeared on-chain. Not exposed at rest.\n\n${hook}\n\nIs yours showing?`;
  return `Is your wallet's public key showing?\n\n${hook}\n\nCheck any address in seconds:`;
}
$('share').onclick = () => {
  if (!current) return;
  const url = FAMOUS[current.address] ? location.href : location.origin + '/';
  window.open('https://x.com/intent/post?text=' + encodeURIComponent(postText(current)) + '&url=' + encodeURIComponent(url), '_blank', 'noopener');
};

/* ---------- API sheet ---------- */
function openSheet(raw) {
  const d = $('dlg');
  if (raw) {
    $('d-title').textContent = 'Raw response'; $('d-sub').textContent = 'Exactly what POST /v1/quantum/exposure returned for this address.';
    $('d-code').textContent = JSON.stringify(last, null, 2); $('d-fine').hidden = true; $('d-copy').textContent = 'Copy response';
  } else {
    const ex = current ? { network: current.network, address: current.address } : { network: 'btc-mainnet', address: '1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF' };
    $('d-title').textContent = 'Check up to 1,000 wallets in one request.';
    $('d-sub').textContent = 'For developers. Send a list of addresses. Get back which keys are exposed, why, since when, the dollars behind them, a risk score and what to do next.';
    $('d-code').textContent = `curl -X POST ${location.origin}/v1/quantum/exposure -H 'content-type: application/json' -d '${JSON.stringify({ addresses: [ex, { network: 'eth-mainnet', address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }] })}'`;
    $('d-fine').hidden = false; $('d-copy').textContent = 'Copy request';
  }
  d.showModal();
}
$('api').onclick = () => openSheet(false);
$('cta').onclick = () => openSheet(false);
$('json').onclick = () => openSheet(true);
$('d-close').onclick = () => $('dlg').close();
$('dlg').addEventListener('click', (e) => { if (e.target === $('dlg')) $('dlg').close(); });
$('d-copy').onclick = async () => { try { await navigator.clipboard.writeText($('d-code').textContent); $('d-copy').textContent = 'Copied'; } catch { $('d-copy').textContent = 'Select the text to copy'; } };

/* ---------- Shared links: /?a=<address> ---------- */
const q = new URLSearchParams(location.search);
if (q.get('a')) {
  $('addr').value = q.get('a');
  $('f').requestSubmit();
}
