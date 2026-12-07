// Bitcoin address parsing: base58check, bech32/bech32m, raw pubkey (P2PK), raw bare multisig.
import { createHash } from 'node:crypto';

const sha256 = (b) => createHash('sha256').update(b).digest();
export const hash160 = (b) => createHash('ripemd160').update(sha256(b)).digest();

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
  let bytes = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeros = 0; for (const c of s) { if (c === '1') zeros++; else break; }
  return Buffer.concat([Buffer.alloc(zeros), bytes]);
}
function b58encode(buf) {
  let n = BigInt('0x' + (buf.toString('hex') || '0')), out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = '1' + out; else break; }
  return out;
}
function b58check(version, payload) {
  const body = Buffer.concat([Buffer.from([version]), payload]);
  return b58encode(Buffer.concat([body, sha256(sha256(body)).subarray(0, 4)]));
}

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
function polymod(v) {
  let chk = 1;
  for (const x of v) { const b = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= GEN[i]; }
  return chk >>> 0;
}
const hrpExpand = (h) => [...h].map((c) => c.charCodeAt(0) >> 5).concat([0], [...h].map((c) => c.charCodeAt(0) & 31));
function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0; const out = [], maxv = (1 << to) - 1;
  for (const v of data) { acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); } }
  if (pad) { if (bits) out.push((acc << (to - bits)) & maxv); }
  else if (bits >= from || ((acc << (to - bits)) & maxv)) throw new Error('bad padding');
  return out;
}
function segwitDecode(addr) {
  const s = addr.toLowerCase();
  if (addr !== s && addr !== addr.toUpperCase()) throw new Error('mixed case');
  const pos = s.lastIndexOf('1'); const hrp = s.slice(0, pos);
  const data = [...s.slice(pos + 1)].map((c) => { const i = CHARSET.indexOf(c); if (i < 0) throw new Error('bad char'); return i; });
  const pm = polymod(hrpExpand(hrp).concat(data));
  const enc = pm === 1 ? 'bech32' : pm === 0x2bc830a3 ? 'bech32m' : null;
  if (!enc) throw new Error('bad checksum');
  const version = data[0];
  const program = Buffer.from(convertBits(data.slice(1, -6), 5, 8, false));
  if ((version === 0) !== (enc === 'bech32')) throw new Error('wrong bech32 variant for witness version');
  return { hrp, version, program };
}
export function segwitEncode(hrp, version, program) {
  const data = [version, ...convertBits([...program], 8, 5, true)];
  const c = version === 0 ? 1 : 0x2bc830a3;
  const pm = polymod(hrpExpand(hrp).concat(data, [0, 0, 0, 0, 0, 0])) ^ c;
  const chk = [0, 1, 2, 3, 4, 5].map((i) => (pm >> (5 * (5 - i))) & 31);
  return hrp + '1' + data.concat(chk).map((d) => CHARSET[d]).join('');
}

/** Returns { addressType, address, script(hex), hash160?(hex), lookup: {kind:'address'|'scripthash', id} } */
export function parseBitcoin(input) {
  const a = String(input).trim();
  const hex = /^[0-9a-fA-F]+$/.test(a) ? a.toLowerCase() : null;

  if (hex && ((hex.length === 66 && /^0[23]/.test(hex)) || (hex.length === 130 && hex.startsWith('04')))) {
    const pk = Buffer.from(hex, 'hex');
    const script = Buffer.concat([Buffer.from([pk.length]), pk, Buffer.from([0xac])]);
    return withScript({ addressType: 'p2pk', address: hex, hash160: hash160(pk).toString('hex') }, script);
  }
  if (hex && hex.length >= 74 && hex.endsWith('ae') && isBareMultisig(Buffer.from(hex, 'hex'))) {
    return withScript({ addressType: 'p2ms', address: hex }, Buffer.from(hex, 'hex'));
  }
  if (/^(bc1|BC1)/.test(a)) {
    const { hrp, version, program } = segwitDecode(a);
    if (hrp !== 'bc') throw new Error('not a mainnet address');
    const addr = a.toLowerCase();
    const script = Buffer.concat([Buffer.from([version === 0 ? 0 : 0x50 + version, program.length]), program]);
    let addressType;
    if (version === 0 && program.length === 20) addressType = 'p2wpkh';
    else if (version === 0 && program.length === 32) addressType = 'p2wsh';
    else if (version === 1 && program.length === 32) addressType = 'p2tr';
    else if (version === 2 && program.length === 32) addressType = 'p2mr';
    else throw new Error(`unsupported witness program v${version}/${program.length}`);
    const out = { addressType, address: addr };
    if (addressType === 'p2wpkh') out.hash160 = program.toString('hex');
    return withScript(out, script, 'address');
  }
  if (/^[13]/.test(a)) {
    const raw = b58decode(a);
    if (raw.length !== 25) throw new Error('bad address length');
    const body = raw.subarray(0, 21);
    if (!sha256(sha256(body)).subarray(0, 4).equals(raw.subarray(21))) throw new Error('bad checksum');
    const h = body.subarray(1);
    if (body[0] === 0x00) {
      const script = Buffer.concat([Buffer.from('76a914', 'hex'), h, Buffer.from('88ac', 'hex')]);
      return withScript({ addressType: 'p2pkh', address: a, hash160: h.toString('hex') }, script, 'address');
    }
    if (body[0] === 0x05) {
      const script = Buffer.concat([Buffer.from('a914', 'hex'), h, Buffer.from('87', 'hex')]);
      return withScript({ addressType: 'p2sh', address: a }, script, 'address');
    }
  }
  throw new Error('unrecognized Bitcoin address');
}

function withScript(o, script, kind = 'scripthash') {
  o.script = script.toString('hex');
  o.lookup = kind === 'address'
    ? { kind, id: o.address }
    : { kind, id: sha256(script).toString('hex') };
  return o;
}

function isBareMultisig(s) {
  const m = s[0] - 0x50, n = s[s.length - 2] - 0x50;
  if (!(m >= 1 && m <= 16 && n >= m && n <= 16)) return false;
  let i = 1, count = 0;
  while (i < s.length - 2) { const l = s[i]; if (l !== 33 && l !== 65) return false; i += 1 + l; count++; }
  return i === s.length - 2 && count === n;
}

/** Other standard addresses that commit to the same hash160(pubkey). */
export function siblingAddresses(parsed) {
  if (!parsed.hash160 || !['p2pkh', 'p2wpkh'].includes(parsed.addressType)) return [];
  const h = Buffer.from(parsed.hash160, 'hex');
  const redeem = Buffer.concat([Buffer.from('0014', 'hex'), h]);
  const all = [
    { addressType: 'p2pkh', address: b58check(0x00, h) },
    { addressType: 'p2wpkh', address: segwitEncode('bc', 0, h) },
    { addressType: 'p2sh-p2wpkh', address: b58check(0x05, hash160(redeem)) },
  ];
  return all.filter((s) => s.address !== parsed.address);
}
