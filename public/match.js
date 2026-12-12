// Street matching shared by the page (search, suggestions) and the server (email alerts),
// so an alert fires for exactly the notices the search would show.
// ---- Latin -> Georgian matching ----
// Approximate: ambiguous letters become character classes, so "chavchavadze" matches ჭავჭავაძე.
const DIGRAPHS = { ch: '[ჩჭ]', sh: 'შ', ts: '[ცწ]', tz: '[ცწ]', dz: 'ძ', kh: 'ხ', zh: 'ჟ', gh: 'ღ', ph: 'ფ', th: 'თ', tch: 'ჭ' };
const SINGLE = {
  a: 'ა', b: 'ბ', g: 'გ', d: 'დ', e: 'ე', v: 'ვ', w: 'ვ', z: 'ზ', t: '[თტ]', i: 'ი', y: 'ი', k: '[კქყ]', l: 'ლ',
  m: 'მ', n: 'ნ', o: 'ო', p: '[პფ]', r: 'რ', s: 'ს', u: 'უ', f: 'ფ', q: '[ყქ]', c: '[ცწჩჭ]', x: 'ხ', j: 'ჯ', h: 'ჰ',
};
// Same ambiguity for Georgian input: a user typing ჩ may mean ჭ.
const KA_VARIANTS = { 'ჩ': '[ჩჭ]', 'ჭ': '[ჩჭ]', 'კ': '[კქყ]', 'ქ': '[კქყ]', 'ყ': '[ყქკ]', 'ტ': '[ტთ]', 'თ': '[ტთ]', 'პ': '[პფ]', 'ფ': '[პფ]', 'წ': '[წც]', 'ც': '[წც]' };
const LATIN_TO_KA_PREVIEW = { ch: 'ჩ', sh: 'შ', ts: 'ც', tz: 'ც', dz: 'ძ', kh: 'ხ', zh: 'ჟ', gh: 'ღ', ph: 'ფ', th: 'თ', tch: 'ჭ', t: 'თ', k: 'კ', p: 'პ', q: 'ყ', c: 'ც' };
const STOP = /\b(street|str|st|ave|avenue|lane|turn|q|qucha|kucha|district|raioni|i|ii|iii|iv|v|vi|vii|viii|ix|x)\b\.?|ქუჩა|ქ\.|გამზირი|გამზ\.|შესახვევი|ჩიხი|კვარტალი|დასახლება|მასივი|რაიონი|ხიდი|მოედანი|ბაღი|პარკი|ტუპიკი/gi;

const isGeorgian = (s) => /[ა-ჿ]/.test(s);

function clean(q) {
  return q.toLowerCase().replace(STOP, ' ').replace(/[^\p{L}\p{N}\s-]/gu, ' ').trim().replace(/\s+/g, ' ');
}

// Georgian nouns change their ending in genitive (ჭავჭავაძე -> ჭავჭავაძის), so drop a final
// vowel, or a typed genitive "ის", from the street's last word.
function stem(word) {
  return word.length > 3 ? word.replace(/(ის|[aeiouyაეიოუ])$/, '') : word;
}
const KA_VOWEL = /^[აეიოუ]$/;

function tokenize(word, ka) {
  const out = [];
  for (let i = 0; i < word.length; ) {
    if (ka) { out.push(KA_VARIANTS[word[i]] || escapeRe(word[i])); i++; continue; }
    const three = word.slice(i, i + 3), two = word.slice(i, i + 2);
    if (DIGRAPHS[three]) { out.push(DIGRAPHS[three]); i += 3; }
    else if (DIGRAPHS[two]) { out.push(DIGRAPHS[two]); i += 2; }
    else { out.push(SINGLE[word[i]] || escapeRe(word[i])); i++; }
  }
  return out;
}

function buildRegex(q) {
  // Notices often drop first names ("რუსთაველის გამზ."), so match on the street's core (last) word only.
  const all = clean(q).split(/[\s-]+/).filter((w) => w.length > 1 && !/\d/.test(w));
  if (!all.length) return null;
  const words = [stem(all[all.length - 1])];
  const ka = isGeorgian(q);
  const parts = words.map((w) => tokenize(w, ka));
  // Genitive often drops the vowel before the final consonant (წერეთელი -> წერეთლის), so make it optional.
  const last = parts[parts.length - 1];
  if (last.length > 3 && KA_VOWEL.test(last[last.length - 2])) last[last.length - 2] += '?';
  return new RegExp(parts.map((p) => p.join('')).join('[\\s\\-.]*'), 'gi');
}

function previewGeorgian(q) {
  const w = clean(q);
  let out = '';
  for (let i = 0; i < w.length; ) {
    const three = w.slice(i, i + 3), two = w.slice(i, i + 2);
    if (LATIN_TO_KA_PREVIEW[three]) { out += LATIN_TO_KA_PREVIEW[three]; i += 3; }
    else if (LATIN_TO_KA_PREVIEW[two]) { out += LATIN_TO_KA_PREVIEW[two]; i += 2; }
    else { const s = SINGLE[w[i]]; out += s && s.length === 1 ? s : (LATIN_TO_KA_PREVIEW[w[i]] || w[i]); i++; }
  }
  return out;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

const DISTRICTS = [
  ['მთაწმინდა', 'Mtatsminda'], ['ვაკე', 'Vake'], ['საბურთალო', 'Saburtalo'], ['კრწანისი', 'Krtsanisi'], ['ისანი', 'Isani'],
  ['სამგორი', 'Samgori'], ['ჩუღურეთი', 'Chughureti'], ['დიდუბე', 'Didube'], ['ნაძალადევი', 'Nadzaladevi'], ['გლდანი', 'Gldani'],
];
const KA_LATIN = { 'ა': 'a', 'ბ': 'b', 'გ': 'g', 'დ': 'd', 'ე': 'e', 'ვ': 'v', 'ზ': 'z', 'თ': 't', 'ი': 'i', 'კ': 'k', 'ლ': 'l', 'მ': 'm', 'ნ': 'n', 'ო': 'o', 'პ': 'p', 'ჟ': 'zh', 'რ': 'r', 'ს': 's', 'ტ': 't', 'უ': 'u', 'ფ': 'p', 'ქ': 'k', 'ღ': 'gh', 'ყ': 'q', 'შ': 'sh', 'ჩ': 'ch', 'ც': 'ts', 'ძ': 'dz', 'წ': 'ts', 'ჭ': 'ch', 'ხ': 'kh', 'ჯ': 'j', 'ჰ': 'h' };
const toLatin = (s) => s.replace(/[ა-ჰ]/g, (c) => KA_LATIN[c] || c).replace(/(^|[\s-])\S/g, (m) => m.toUpperCase());

if (typeof module !== 'undefined') {
  module.exports = { buildRegex, clean, isGeorgian, escapeHtml, toLatin, DISTRICTS };
}
