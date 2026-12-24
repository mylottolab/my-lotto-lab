// =====================================================================
// 한국전통운세 (KoreanFortune · koreanfortune.kr) — 웹 결제            2026-11-24 신설
//
//   로또앱과 같은 이니시스 상점(INICIS_MID · INICIS_PRO_HASHKEY)과
//   같은 PayPal 계정(PAYPAL_CLIENT_ID · PAYPAL_CLIENT_SECRET · PAYPAL_MODE)을 그대로 씁니다.
//   새 환경변수는 없습니다. 기록은 fortune_ 로 시작하는 표에만 남깁니다(로또 포인트와 섞이지 않음).
//
//   GET  /api/fortune/products                 상품·가격
//   GET  /api/fortune/ent?uid=                 이 기기(또는 연결된 이메일)가 산 것
//   POST /api/fortune/inicis/prepare           { uid, product, bkey, year, email, name, lang }
//   POST /api/fortune/inicis/return            이니시스가 결제 후 돌려보내는 곳 → 승인 → 사이트로
//   POST /api/fortune/inicis/noti              (이니시스 통보 — OK만 응답)
//   GET  /api/fortune/paypal/client-id
//   POST /api/fortune/paypal/create            { uid, product, bkey, year, email, lang }
//   POST /api/fortune/paypal/capture           { orderID }
//   POST /api/fortune/restore                  { uid, email, oid } — 다른 기기에서 구매 복원 (앱 결제는 oid=GPA.… 만)
//   POST /api/fortune/people                   { uid, bkey } — 1년 이용권에 사람 등록(본인 포함 4명)
//   POST /api/fortune/google/verify            { uid, productId, purchaseToken, bkey, year } — 안드로이드 앱 결제
//
//   🎁 선물 (2026-12-24 · sql/fortune_gift.sql)
//   POST /api/fortune/gift/prepare            { product, email, sender, message, site } — 선물 결제창 값
//          product: sub(1년 이용권) · saju(평생 사주) · toj(토정비결) · ctt1…cvv2(AI 역술가 상담) — site: 'dosa' 면 도사님께 물어봐
//   GET  /api/fortune/gift/peek?code=          선물 보기
//   POST /api/fortune/gift/redeem              { code, uid, email, bkey, topic } — 받는 분 이메일(+사람 · 역술가)로 열기
//
//   사전 준비 SQL: sql/fortune_tables.sql (사용자가 SQL Editor에서 실행)
// =====================================================================
const express = require('express');
const crypto = require('crypto');
const https = require('https');
const router = express.Router();
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const MID = process.env.INICIS_MID || 'SIRallimlo';
const HASH_KEY = process.env.INICIS_PRO_HASHKEY;
const SERVER_URL = process.env.SERVER_URL || 'https://my-lotto-lab-api.onrender.com';
const SITE = process.env.FORTUNE_SITE_URL || 'https://koreanfortune.kr';
// 2026-12-16 도사님께 물어봐(askdosa.com) — 같은 상품 · 같은 서버. 그 집에서 낸 주문은 번호가 AD_로 시작하고 결제 뒤 그 집으로 돌아갑니다
const DOSA_SITE = process.env.DOSA_SITE_URL || 'https://askdosa.com';
const isDosa = (b) => b && b.site === 'dosa';
const siteOf = (oid) => (/^AD_/.test(String(oid || '')) ? DOSA_SITE : SITE);
// 관리 통계용: Ask Dosa 주문에 site='dosa' 표시 (fortune_orders.site 열이 없으면 조용히 넘어감 — 결제에는 영향 없음)
const markSite = (b, oid) => { if (isDosa(b)) supabase.from('fortune_orders').update({ site: 'dosa' }).eq('oid', oid).then(() => {}, () => {}); };
const PAYPAL_CLIENT_ID = process.env.PAYPAL_CLIENT_ID;
const PAYPAL_CLIENT_SECRET = process.env.PAYPAL_CLIENT_SECRET;
const PAYPAL_MODE = process.env.PAYPAL_MODE || 'sandbox';
const PAYPAL_API = PAYPAL_MODE === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

// ── 상품 (가격은 여기서만 정합니다 — 화면은 이 값을 받아 보여 줍니다) ──
const PRODUCTS = {
  sub:  { krw: 19900, usd: '14.99', name: { ko: '한국전통운세 1년 구독', en: 'KoreanFortune 1-year pass' } },
  saju: { krw: 9900,  usd: '7.99',  name: { ko: '평생 사주 풀이', en: 'KoreanFortune life reading' } },
  toj:  { krw: 4900,  usd: '3.99',  name: { ko: '토정비결', en: 'KoreanFortune Tojeong' } },
  // 2026-11-26 이사 방향 · 좋은 날(한 사람 · 한 해) / 행운의 번호 묶음(웹 전용 · 한 사람 · 한 로또)
  move:   { krw: 3000, usd: '1.99', name: { ko: '이사 방향 · 좋은 날', en: 'KoreanFortune moving direction' } },
  lot50:  { krw: 1500, usd: '0.99', name: { ko: '행운의 번호 50개', en: 'KoreanFortune 50 lucky number sets' } },
  lot100: { krw: 2500, usd: '1.99', name: { ko: '행운의 번호 100개', en: 'KoreanFortune 100 lucky number sets' } },
  // 종합판단운세 — 한 사람 · 한 날짜 · 한 사안마다 (year = 그날 YYYYMMDD, topic = 사안)
  jdg:  { krw: 5000, usd: '3.99', name: { ko: '종합판단운세 기본형', en: 'KoreanFortune verdict (basic)' } },
  jdgx: { krw: 7000, usd: '4.99', name: { ko: '종합판단운세 상세형', en: 'KoreanFortune verdict (detailed)' } },
  // AI 역술가 상담 — 한 번(질문 20회 · 최대 30분) · 손님:역술가 = 글:글(tt) · 글:음성(tv) · 음성:글(vt) · 음성:음성(vv) · 1 중급 / 2 상급
  //   bkey = 상담받는 사람, topic = 역술가(CS_ADV). 상담 자체는 Supabase 함수 kf-consult 가 맡습니다.
  ctt1: { krw: 6600,  usd: '4.99',  name: { ko: 'AI 역술가 상담 · 글→글 중급', en: 'KoreanFortune AI reading · text/text standard' } },
  ctt2: { krw: 8800,  usd: '5.99',  name: { ko: 'AI 역술가 상담 · 글→글 상급', en: 'KoreanFortune AI reading · text/text premium' } },
  ctv1: { krw: 9900,  usd: '7.99',  name: { ko: 'AI 역술가 상담 · 글→음성 중급', en: 'KoreanFortune AI reading · text/voice standard' } },
  ctv2: { krw: 13200, usd: '9.99',  name: { ko: 'AI 역술가 상담 · 글→음성 상급', en: 'KoreanFortune AI reading · text/voice premium' } },
  cvt1: { krw: 9900,  usd: '7.99',  name: { ko: 'AI 역술가 상담 · 음성→글 중급', en: 'KoreanFortune AI reading · voice/text standard' } },
  cvt2: { krw: 13200, usd: '9.99',  name: { ko: 'AI 역술가 상담 · 음성→글 상급', en: 'KoreanFortune AI reading · voice/text premium' } },
  cvv1: { krw: 13200, usd: '9.99',  name: { ko: 'AI 역술가 상담 · 음성→음성 중급', en: 'KoreanFortune AI reading · voice/voice standard' } },
  cvv2: { krw: 16500, usd: '12.99', name: { ko: 'AI 역술가 상담 · 음성→음성 상급', en: 'KoreanFortune AI reading · voice/voice premium' } },
};
const CS_ADV = ['cheongun', 'maehwa', 'baekrok', 'dallae', 'sodam', 'yeonbun', 'geumgang', 'munchang', 'gilji', 'junghwa'];
const isCs = (k) => /^c(tt|tv|vt|vv)[12]$/.test(String(k || ''));
const LOTTO_GAMES = 12;   // 행운의 번호: year 칸에 「로또 번호 + 1」(1~12)을 적습니다
const isLot = (p) => p === 'lot50' || p === 'lot100';
const JDG_TOPICS = ['move', 'contract', 'open', 'exam', 'wedding', 'date', 'travel', 'invest', 'health'];
const isJdg = (k) => k === 'jdg' || k === 'jdgx';
function okDay(n) { n = Number(n); if (!Number.isInteger(n) || n < 19000101 || n > 21001231) return false; const y = Math.floor(n / 10000), m = Math.floor(n / 100) % 100, d = n % 100, t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d; }
function topicOf(b) { return isJdg(b.product) || isCs(b.product) ? String(b.topic || '') : null; }
function yearOf(b) { return (b.product === 'toj' || b.product === 'move' || isJdg(b.product)) ? Number(b.year) : isLot(b.product) ? Number(b.game) + 1 : null; }
function suffixOf(b) { return (b.product === 'toj' || b.product === 'move') ? ` ${b.year}` : isJdg(b.product) ? ` ${b.year}` : isCs(b.product) ? ` (${b.topic})` : ''; }

const okUid = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(s);
const okEmail = (s) => typeof s === 'string' && s.length <= 120 && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(s);
const okBkey = (s) => typeof s === 'string' && /^[0-9A-Za-z:._-]{6,40}$/.test(s);
const sha512b64 = (s) => crypto.createHash('sha512').update(s, 'utf8').digest('base64');

function checkOrder(b) {
  const p = PRODUCTS[b.product];
  if (!p) return '상품이 올바르지 않습니다.';
  if (!okUid(b.uid)) return '기기 정보가 올바르지 않습니다.';
  if (!okEmail(b.email)) return '이메일을 확인해 주세요.';
  if (b.product !== 'sub' && !okBkey(b.bkey)) return '대상(생년월일) 정보가 없습니다.';
  if ((b.product === 'toj' || b.product === 'move') && !(Number(b.year) >= 2020 && Number(b.year) <= 2100)) return '연도가 올바르지 않습니다.';
  if (isJdg(b.product) && (!okDay(b.year) || JDG_TOPICS.indexOf(String(b.topic)) < 0)) return '날짜나 사안이 올바르지 않습니다.';
  if (isCs(b.product) && CS_ADV.indexOf(String(b.topic)) < 0) return '역술가를 다시 골라 주세요.';
  if (isLot(b.product) && !(Number.isInteger(Number(b.game)) && Number(b.game) >= 0 && Number(b.game) < LOTTO_GAMES)) return '로또 종류가 올바르지 않습니다.';
  return null;
}

// 결제 완료 → 권한 기록 (구독은 1년 · 기존 구독이 남아 있으면 그 뒤로 이어 붙임)
async function grant(order) {
  let expires = null;
  if (order.product === 'sub') {
    const { data: cur } = await supabase.from('fortune_orders').select('expires_at')
      .eq('uid', order.uid).eq('product', 'sub').eq('status', 'completed')
      .order('expires_at', { ascending: false }).limit(1).maybeSingle();
    const base = cur && cur.expires_at && new Date(cur.expires_at) > new Date() ? new Date(cur.expires_at) : new Date();
    base.setFullYear(base.getFullYear() + 1);
    expires = base.toISOString();
  }
  return supabase.from('fortune_orders').update({
    status: 'completed', completed_at: new Date().toISOString(), expires_at: expires, tid: order.tid || null,
  }).eq('oid', order.oid);
}

// ── 상품·가격 ──
router.get('/products', (req, res) => {
  res.json(Object.fromEntries(Object.entries(PRODUCTS).map(([k, v]) => [k, { krw: v.krw, usd: v.usd }])));
});

// ── 산 것 ──
//   이 기기(uid)의 주문 + 「구매 복원」으로 이어 붙인 것(이메일 · 예전 기기 uid:…)을 모두 모읍니다.
const GP_EMAIL = 'google-play@koreanfortune.kr';   // 앱 결제는 이메일이 없어 이 값으로 저장 — 이메일 복원에 절대 쓰지 않음
const SUB_PEOPLE = 4;                              // 1년 이용권으로 볼 수 있는 사람 수(본인 포함)
async function ownedOrders(uid) {
  const { data: links } = await supabase.from('fortune_links').select('email').eq('uid', uid);
  const emails = [], uids = [uid];
  (links || []).forEach((l) => { if (l.email.indexOf('uid:') === 0) uids.push(l.email.slice(4)); else if (l.email !== GP_EMAIL) emails.push(l.email); });
  const cols = 'oid,product,bkey,year,topic,expires_at,created_at';
  const r1 = await supabase.from('fortune_orders').select(cols).eq('status', 'completed').in('uid', uids);
  if (r1.error) throw new Error(r1.error.message);
  let data = r1.data || [];
  if (emails.length) {
    const r2 = await supabase.from('fortune_orders').select(cols).eq('status', 'completed').in('email', emails);
    if (!r2.error) data = data.concat(r2.data || []);
  }
  const seen = {}; return data.filter((o) => (seen[o.oid] ? false : (seen[o.oid] = true)));
}
// 이용권 자리의 주인 = 처음 산 1년 이용권 주문(연장해도 같은 4명이 이어짐)
function subAnchor(orders) {
  const now = new Date().toISOString();
  const subs = orders.filter((o) => o.product === 'sub' && o.expires_at);
  if (!subs.some((o) => o.expires_at > now)) return null;
  subs.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return subs[0].oid;
}
async function entOf(uid) {
  const data = await ownedOrders(uid);
  const ent = { sub: null, saju: [], toj: {}, move: {}, lot: [], jdg: [], cs: [], people: [], peopleMax: SUB_PEOPLE };
  data.forEach((o) => {
    if (o.product === 'sub' && o.expires_at) { const d = o.expires_at.slice(0, 10); if (!ent.sub || d > ent.sub) ent.sub = d; }
    if (o.product === 'saju' && o.bkey && ent.saju.indexOf(o.bkey) < 0) ent.saju.push(o.bkey);
    if (o.product === 'toj' && o.bkey) { const a = (ent.toj[o.year] = ent.toj[o.year] || []); if (a.indexOf(o.bkey) < 0) a.push(o.bkey); }
    if (o.product === 'move' && o.bkey) { const a = (ent.move[o.year] = ent.move[o.year] || []); if (a.indexOf(o.bkey) < 0) a.push(o.bkey); }
    if (isCs(o.product) && o.bkey) ent.cs.push({ oid: o.oid, p: o.product, bkey: o.bkey, a: o.topic, at: o.created_at });
    if (isJdg(o.product) && o.bkey) ent.jdg.push({ oid: o.oid, bkey: o.bkey, d: o.year, t: o.topic, x: o.product === 'jdgx' ? 1 : 0 });
    if (isLot(o.product) && o.bkey) ent.lot.push({ oid: o.oid, p: o.product, bkey: o.bkey, g: (o.year || 1) - 1, at: o.created_at });
  });
  const anchor = subAnchor(data);
  if (anchor) {
    const { data: ppl } = await supabase.from('fortune_people').select('bkey').eq('oid', anchor).order('created_at');
    ent.people = (ppl || []).map((x) => x.bkey);
  }
  return { ent, anchor };
}
router.get('/ent', async (req, res) => {
  const uid = req.query.uid;
  if (!okUid(uid)) return res.status(400).json({ error: 'uid' });
  try { res.json((await entOf(uid)).ent); } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 1년 이용권에 사람 등록 (본인 포함 4명 · 한 번 등록하면 바꾸지 않음) ──
router.post('/people', async (req, res) => {
  const { uid, bkey } = req.body || {};
  if (!okUid(uid) || !okBkey(bkey)) return res.status(400).json({ error: 'input' });
  try {
    const { ent, anchor } = await entOf(uid);
    if (!anchor) return res.status(403).json({ error: 'nosub' });
    if (ent.people.indexOf(bkey) < 0) {
      if (ent.people.length >= SUB_PEOPLE) return res.status(409).json({ error: 'full', ent });
      const { error } = await supabase.from('fortune_people').insert({ oid: anchor, bkey, uid });
      if (error && !/duplicate/i.test(error.message)) return res.status(500).json({ error: 'db' });
      ent.people.push(bkey);
    }
    res.json(ent);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 이니시스: 준비 ──
router.post('/inicis/prepare', async (req, res) => {
  const b = req.body || {};
  const err = checkOrder(b);
  if (err) return res.status(400).json({ error: err });
  if (!HASH_KEY) return res.status(500).json({ error: '카드 결제가 아직 설정되지 않았습니다.' });
  const p = PRODUCTS[b.product];
  const timestamp = Date.now().toString();
  const oid = `${isDosa(b) ? 'AD' : 'KF'}_${timestamp}_${crypto.randomBytes(3).toString('hex')}`;
  const amt = String(p.krw);
  const goodname = p.name.ko + suffixOf(b);
  const { error } = await supabase.from('fortune_orders').insert({
    oid, uid: b.uid, email: b.email.toLowerCase(), product: b.product, bkey: b.bkey || null,
    year: yearOf(b), topic: topicOf(b), method: 'inicis', amount: p.krw, currency: 'KRW',
    lang: String(b.lang || '').slice(0, 10), status: 'created',
  });
  if (error) { console.error('[fortune] 주문 저장 실패:', error.message); return res.status(500).json({ error: '결제 준비 중 오류가 발생했습니다.' }); }
  markSite(b, oid);
  res.json({
    mid: MID, oid, amt, goodname, buyername: String(b.name || (isDosa(b) ? 'AskDosa' : 'KoreanFortune')).slice(0, 30), buyeremail: b.email, timestamp,
    chkfake: sha512b64(`${amt}${oid}${timestamp}${HASH_KEY}`),
    nextUrl: `${SERVER_URL}/api/fortune/inicis/return`, notiUrl: `${SERVER_URL}/api/fortune/inicis/noti`, closeUrl: isDosa(b) ? `${DOSA_SITE}/#consult` : `${SITE}/#pay`,
  });
});

function inicisApprove(idc, mid, tid, amt) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(`P_MID=${encodeURIComponent(mid)}&P_AUTH_TID=${encodeURIComponent(tid)}&P_AMT=${encodeURIComponent(amt)}&P_CHARSET=UTF-8`, 'utf8');
    if (!/^[a-z]{0,8}$/i.test(idc || '')) return reject(new Error('bad idc'));
    const r = https.request({ hostname: `${idc}paypro.inicis.com`, path: '/payment/v1/rest/payAppl.ini', method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'Content-Length': buf.length } }, (resp) => {
      let d = ''; resp.on('data', (c) => (d += c));
      resp.on('end', () => { const o = {}; for (const [k, v] of new URLSearchParams(d).entries()) o[k] = v; resolve(o); });
    });
    r.on('error', reject); r.write(buf); r.end();
  });
}

const back = (res, ok, extra, oid) => res.redirect(`${siteOf(oid)}/#paid?${ok ? 'ok=1' : 'ok=0'}${extra ? '&' + extra : ''}`);

// ── 이니시스: 결과 ──
router.post('/inicis/return', async (req, res) => {
  const { P_STATUS, P_RMESG, P_MID, P_OID, P_AUTH_TID, P_AMT, P_IDCNAME } = req.body || {};
  if (/^KGD?_/.test(String(P_OID || ''))) return giftReturn(req, res);   // 🎁 선물 결제
  if (P_STATUS !== '00') return back(res, false, 'msg=' + encodeURIComponent(P_RMESG || ''), P_OID);
  const { data: order } = await supabase.from('fortune_orders').select('*').eq('oid', P_OID).maybeSingle();
  if (!order) return back(res, false, 'msg=order', P_OID);
  if (order.status === 'completed') return back(res, true, 'oid=' + encodeURIComponent(P_OID), P_OID);
  if (String(order.amount) !== String(P_AMT)) {
    console.error('[fortune] 금액 불일치', P_OID, order.amount, P_AMT);
    return back(res, false, 'msg=amount', P_OID);
  }
  try {
    const r = await inicisApprove(P_IDCNAME, P_MID, P_AUTH_TID, P_AMT);
    if (r.P_STATUS === '00') {
      await grant({ ...order, tid: r.P_APPL_TID || r.P_TID });
      return back(res, true, 'oid=' + encodeURIComponent(P_OID), P_OID);
    }
    await supabase.from('fortune_orders').update({ status: 'failed' }).eq('oid', P_OID);
    return back(res, false, 'msg=' + encodeURIComponent(r.P_RMESG1 || r.P_RMESG || ''), P_OID);
  } catch (e) {
    console.error('[fortune] 이니시스 승인 오류:', e.message);
    await supabase.from('fortune_orders').update({ status: 'failed' }).eq('oid', P_OID);
    return back(res, false, 'msg=approve', P_OID);
  }
});
router.post('/inicis/noti', (req, res) => res.send('OK'));

// ── 🎁 선물 (2026-12-24) ─────────────────────────────────────────────
//   선물은 1년 이용권만(사람 · 날짜를 고르지 않아도 되는 상품). 값은 PRODUCTS.sub 그대로.
//   돈을 낸 분에게는 열리지 않고(fortune_orders 에 넣지 않음) 선물 번호만 생깁니다.
const GIFT_PRODUCTS = ['sub', 'saju', 'toj', 'ctt1', 'ctt2', 'ctv1', 'ctv2', 'cvt1', 'cvt2', 'cvv1', 'cvv2'];   // 2026-12-24 2차: 사주 · 토정비결 · 상담도
/* 받을 때 고르는 것: 사주 · 토정비결 · 상담은 「누구의」(bkey), 상담은 「어느 역술가」(topic). 토정비결은 받는 날의 해(11월부터 새해 것 — 앱과 같음) */
const tojYearNow = () => { const k = new Date(Date.now() + 9 * 3600e3); return k.getUTCMonth() + 1 >= 11 ? k.getUTCFullYear() + 1 : k.getUTCFullYear(); };
/* 도사님께 물어봐에서 산 선물은 주문번호가 KGD_ 로 시작 — 결제 뒤 askdosa.com 으로 돌려보냄 */
const giftSite = (oid) => (/^KGD_/.test(String(oid || '')) ? DOSA_SITE : SITE);
/* 첫 글자는 M · G 가 아니게 — 「구매 복원」이 M…(애플) · GPA.(구글) 주문번호로 오해하지 않도록 */
const giftCode = () => { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', f = 'ABCDEFHJKNPQRSTUVWXYZ23456789'; const b = crypto.randomBytes(12); let c = f[b[0] % f.length]; for (let i = 1; i < 12; i++) c += a[b[i] % a.length]; return c; };
const normCode = (c) => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
router.post('/gift/prepare', async (req, res) => {
  const b = req.body || {}, product = GIFT_PRODUCTS.indexOf(b.product) >= 0 ? b.product : 'sub', p = PRODUCTS[product], dosa = b.site === 'dosa';
  if (!okEmail(b.email)) return res.status(400).json({ error: '이메일을 확인해 주세요.' });
  if (!HASH_KEY) return res.status(500).json({ error: '카드 결제가 아직 설정되지 않았습니다.' });
  const timestamp = Date.now().toString(), oid = `${dosa ? 'KGD' : 'KG'}_${timestamp}_${crypto.randomBytes(3).toString('hex')}`, code = giftCode(), amt = String(p.krw);
  const { error } = await supabase.from('fortune_gifts').insert({ code, oid, product, amount: p.krw, buyer_email: b.email.toLowerCase(),
    sender: String(b.sender || '').trim().slice(0, 30) || null, message: String(b.message || '').trim().slice(0, 200) || null,
    req_memo: String(b.memo || '').trim().slice(0, 300) || null });
  if (error) { console.error('[fortune] 선물 주문 저장 실패:', error.message); return res.status(500).json({ error: '결제 준비 중 오류가 발생했습니다.' }); }
  res.json({ mid: MID, oid, amt, goodname: (dosa ? '도사님께 물어봐 선물 · ' : '한국전통운세 선물 · ') + p.name.ko, buyername: String(b.sender || 'KoreanFortune').slice(0, 30), buyeremail: b.email, timestamp,
    chkfake: sha512b64(`${amt}${oid}${timestamp}${HASH_KEY}`),
    nextUrl: `${SERVER_URL}/api/fortune/inicis/return`, notiUrl: `${SERVER_URL}/api/fortune/inicis/noti`, closeUrl: `${dosa ? DOSA_SITE : SITE}/gift.html?webpaid=0` });
});
async function giftReturn(req, res) {
  const { P_STATUS, P_RMESG, P_MID, P_OID, P_AUTH_TID, P_AMT, P_IDCNAME } = req.body || {};
  const go = (q) => res.redirect(`${giftSite(P_OID)}/gift.html?${q}`);
  if (P_STATUS !== '00') return go('webpaid=0&msg=' + encodeURIComponent(P_RMESG || ''));
  const { data: g } = await supabase.from('fortune_gifts').select('*').eq('oid', P_OID).maybeSingle();
  if (!g) return go('webpaid=0&msg=order');
  if (g.status !== 'created') return go('made=' + g.code);
  if (String(g.amount) !== String(P_AMT)) { console.error('[fortune] 선물 금액 불일치', P_OID, g.amount, P_AMT); return go('webpaid=0&msg=amount'); }
  try {
    const r = await inicisApprove(P_IDCNAME, P_MID, P_AUTH_TID, P_AMT);
    if (r.P_STATUS !== '00') { await supabase.from('fortune_gifts').update({ status: 'canceled' }).eq('oid', P_OID); return go('webpaid=0&msg=' + encodeURIComponent(r.P_RMESG1 || r.P_RMESG || '')); }
    await supabase.from('fortune_gifts').update({ status: 'paid', paid_at: new Date().toISOString(), tid: r.P_APPL_TID || r.P_TID || null }).eq('oid', P_OID).eq('status', 'created');
    return go('made=' + g.code);
  } catch (e) { console.error('[fortune] 선물 승인 오류:', e.message); return go('webpaid=0&msg=approve'); }
}
router.get('/gift/peek', async (req, res) => {
  const code = normCode(req.query.code);
  if (code.length !== 12) return res.status(400).json({ error: 'no_gift' });
  const { data: g } = await supabase.from('fortune_gifts').select('product, sender, message, status, redeemed_at').eq('code', code).maybeSingle();
  if (!g || g.status === 'created') return res.status(404).json({ error: 'no_gift' });
  res.json({ ok: true, product: g.product, sender: g.sender, message: g.message, status: g.status, redeemed_at: g.redeemed_at });
});
router.post('/gift/redeem', async (req, res) => {
  const b = req.body || {}, code = normCode(b.code);
  if (code.length !== 12 || !okEmail(b.email) || (b.uid && !okUid(b.uid))) return res.status(400).json({ error: 'input' });
  /* 사람 · 역술가가 필요한 선물이면 먼저 확인(번호를 쓰기 전에) */
  const { data: g0 } = await supabase.from('fortune_gifts').select('product, status').eq('code', code).maybeSingle();
  if (!g0 || g0.status === 'created') return res.status(404).json({ error: 'no_gift' });
  if (g0.product !== 'sub' && !okBkey(b.bkey)) return res.status(400).json({ error: 'need_person' });
  if (isCs(g0.product) && CS_ADV.indexOf(String(b.topic)) < 0) return res.status(400).json({ error: 'need_adv' });
  const email = b.email.toLowerCase();
  if (email === GP_EMAIL) return res.status(400).json({ error: 'input' });
  /* 먼저 「받음」으로 바꾼 한 번만 열립니다(두 번 누르거나 두 사람이 동시에 열어도 하나만) */
  const { data: took } = await supabase.from('fortune_gifts').update({ status: 'redeemed', redeemed_email: email, redeemed_uid: b.uid || null, redeemed_at: new Date().toISOString() })
    .eq('code', code).eq('status', 'paid').select('code, product');
  if (!took || !took.length) {
    const { data: g } = await supabase.from('fortune_gifts').select('status').eq('code', code).maybeSingle();
    return res.status(409).json({ error: !g || g.status === 'created' ? 'no_gift' : g.status === 'redeemed' ? 'used' : 'canceled' });
  }
  const uid = b.uid || ('gift' + code.toLowerCase() + 'xxxx');   // 기기 번호가 없으면 이메일로만(구매 복원)
  const pr = took[0].product;
  const order = { oid: code, uid, email, product: pr, bkey: pr === 'sub' ? null : b.bkey, year: pr === 'toj' ? tojYearNow() : null,
    topic: isCs(pr) ? String(b.topic) : null, method: 'gift', amount: 0, currency: 'KRW', lang: 'ko', status: 'created' };
  const { error } = await supabase.from('fortune_orders').insert(order);
  if (error) {
    console.error('[fortune] 🔴 선물 받기 저장 실패 — 되돌림:', code, error.message);
    await supabase.from('fortune_gifts').update({ status: 'paid', redeemed_email: null, redeemed_uid: null, redeemed_at: null }).eq('code', code);
    return res.status(500).json({ error: 'db' });
  }
  await grant(order);
  if (b.uid) await supabase.from('fortune_links').upsert({ uid: b.uid, email }, { onConflict: 'uid,email' });
  res.json({ ok: true, product: pr, order: code, year: order.year });
});

// ── PayPal ──
async function paypalToken() {
  if (!PAYPAL_CLIENT_ID || !PAYPAL_CLIENT_SECRET) throw new Error('PayPal 미설정');
  const r = await fetch(`${PAYPAL_API}/v1/oauth2/token`, { method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${PAYPAL_CLIENT_ID}:${PAYPAL_CLIENT_SECRET}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials' });
  const d = await r.json(); if (!r.ok) throw new Error('PayPal 토큰 실패'); return d.access_token;
}
router.get('/paypal/client-id', (req, res) => {
  if (!PAYPAL_CLIENT_ID) return res.status(500).json({ error: 'PayPal 미설정' });
  res.json({ clientId: PAYPAL_CLIENT_ID, mode: PAYPAL_MODE });
});
router.post('/paypal/create', async (req, res) => {
  const b = req.body || {};
  const err = checkOrder(b);
  if (err) return res.status(400).json({ error: err });
  try {
    const p = PRODUCTS[b.product];
    const token = await paypalToken();
    const r = await fetch(`${PAYPAL_API}/v2/checkout/orders`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ intent: 'CAPTURE', purchase_units: [{ amount: { currency_code: 'USD', value: p.usd },
        description: (isDosa(b) ? p.name.en.replace('KoreanFortune', 'Ask Dosa') : p.name.en) + suffixOf(b) }],
        application_context: { brand_name: isDosa(b) ? 'Ask Dosa' : 'KoreanFortune', shipping_preference: 'NO_SHIPPING' } }) });
    const d = await r.json();
    if (!r.ok) { console.error('[fortune] PayPal 주문 실패', JSON.stringify(d)); return res.status(500).json({ error: '주문 생성 실패' }); }
    const { error } = await supabase.from('fortune_orders').insert({
      oid: d.id, uid: b.uid, email: b.email.toLowerCase(), product: b.product, bkey: b.bkey || null,
      year: yearOf(b), topic: topicOf(b), method: 'paypal', amount: Number(p.usd), currency: 'USD',
      lang: String(b.lang || '').slice(0, 10), status: 'created',
    });
    if (error) { console.error('[fortune] 주문 저장 실패:', error.message); return res.status(500).json({ error: '결제 준비 중 오류' }); }
    markSite(b, d.id);
    res.json({ id: d.id });
  } catch (e) { console.error('[fortune] PayPal create 오류', e.message); res.status(500).json({ error: '결제 준비 중 오류' }); }
});
router.post('/paypal/capture', async (req, res) => {
  const id = (req.body || {}).orderID;
  if (!id || !/^[A-Z0-9]{8,40}$/.test(id)) return res.status(400).json({ error: 'orderID' });
  const { data: order } = await supabase.from('fortune_orders').select('*').eq('oid', id).maybeSingle();
  if (!order) return res.status(400).json({ error: '주문 정보를 찾을 수 없습니다.' });
  if (order.status === 'completed') return res.json({ ok: true });
  try {
    const token = await paypalToken();
    const r = await fetch(`${PAYPAL_API}/v2/checkout/orders/${id}/capture`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
    const d = await r.json();
    const already = r.status === 422 && d.details && d.details[0] && d.details[0].issue === 'ORDER_ALREADY_CAPTURED';
    if (!already && (!r.ok || d.status !== 'COMPLETED')) {
      await supabase.from('fortune_orders').update({ status: 'failed' }).eq('oid', id);
      return res.status(400).json({ error: '결제 승인 실패' });
    }
    const cap = d.purchase_units && d.purchase_units[0] && d.purchase_units[0].payments && d.purchase_units[0].payments.captures && d.purchase_units[0].payments.captures[0];
    if (cap && cap.amount && Number(cap.amount.value) !== Number(order.amount)) {
      console.error('[fortune] PayPal 금액 불일치', id, cap.amount.value, order.amount);
    }
    await grant({ ...order, tid: cap ? cap.id : null });
    res.json({ ok: true });
  } catch (e) { console.error('[fortune] PayPal capture 오류', e.message); res.status(500).json({ error: '결제 승인 처리 오류' }); }
});

// ── 다른 기기에서 복원 ──
//   웹 결제: 결제 때 쓴 이메일 + 주문번호(영수증에 있음)
//   앱 결제(구글 플레이): 구글 영수증 메일의 주문번호(GPA.…)만 — 예전 휴대폰에서 산 것을 모두 이어 붙임
router.post('/restore', async (req, res) => {
  const { uid, email } = req.body || {};
  let oid = String((req.body || {}).oid || '').trim().replace(/^GP:/i, '');
  if (/^[A-Za-z0-9]{4}[- ]?[A-Za-z0-9]{4}[- ]?[A-Za-z0-9]{4}$/.test(oid)) oid = oid.toUpperCase().replace(/[^0-9A-Z]/g, '');   // 🎁 선물 번호(ABCD-EFGH-JKMN)
  if (!okUid(uid) || !oid || oid.length > 80) return res.status(400).json({ error: 'input' });
  // 구글·애플 심사용: 「구매 복원」 주문번호 칸에 심사 코드(Render 환경변수 FORTUNE_REVIEW_CODE)를 넣으면 이 기기에 1년 이용권 30일
  const RC = process.env.FORTUNE_REVIEW_CODE;
  if (RC && RC.length >= 8 && oid === RC) {
    const roid = 'REVIEW:' + uid;
    const { data: had } = await supabase.from('fortune_orders').select('oid').eq('oid', roid).maybeSingle();
    if (!had) {
      const { error } = await supabase.from('fortune_orders').insert({
        oid: roid, uid, email: GP_EMAIL, product: 'sub', method: 'review', amount: 0, currency: 'KRW',
        status: 'completed', completed_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30 * 864e5).toISOString() });
      if (error) { console.error('[fortune] 심사 코드 저장 실패', error.message); return res.status(500).json({ error: 'db' }); }
      console.log('[fortune] 심사 코드 사용', uid.slice(0, 8));
    }
    // 심사원이 상담방까지 볼 수 있게: 지금 고른 사람(bkey)으로 「말로 묻고 목소리로 듣기 · 상급」 상담 1회 (2026-12-17)
    const rb = (req.body || {}).bkey;
    if (okBkey(rb)) {
      const coid = 'REVIEWCS:' + uid;
      const { data: hc } = await supabase.from('fortune_orders').select('oid').eq('oid', coid).maybeSingle();
      if (!hc) {
        const { error: ce } = await supabase.from('fortune_orders').insert({
          oid: coid, uid, email: GP_EMAIL, product: 'cvv2', bkey: rb, topic: 'cheongun', method: 'review', amount: 0, currency: 'KRW',
          status: 'completed', completed_at: new Date().toISOString() });
        if (ce) console.error('[fortune] 심사 상담 저장 실패', ce.message);
      }
    }
    return res.json({ ok: true });
  }
  if (/^GPA\.[0-9.-]+$/i.test(oid)) {
    const { data } = await supabase.from('fortune_orders').select('uid').eq('oid', 'GP:' + oid.toUpperCase()).eq('status', 'completed').maybeSingle();
    if (!data) return res.status(404).json({ error: 'notfound' });
    if (data.uid !== uid) {
      const { data: old } = await supabase.from('fortune_links').select('email').eq('uid', data.uid);
      const rows = [{ uid, email: 'uid:' + data.uid }].concat((old || []).filter((l) => l.email !== 'uid:' + uid).map((l) => ({ uid, email: l.email })));
      await supabase.from('fortune_links').upsert(rows, { onConflict: 'uid,email' });
    }
    return res.json({ ok: true });
  }
  if (/^M[A-Z0-9]{7,14}$/.test(oid.toUpperCase())) {
    try { return (await restoreApple(uid, oid.toUpperCase())) ? res.json({ ok: true }) : res.status(404).json({ error: 'notfound' }); }
    catch (e) { console.error('[fortune] 애플 복원 오류', e.message); return res.status(404).json({ error: 'notfound' }); }
  }
  if (!okEmail(email) || email.toLowerCase() === GP_EMAIL) return res.status(400).json({ error: 'input' });
  const { data } = await supabase.from('fortune_orders').select('oid').eq('oid', oid)
    .eq('email', email.toLowerCase()).eq('status', 'completed').maybeSingle();
  if (!data) return res.status(404).json({ error: 'notfound' });
  await supabase.from('fortune_links').upsert({ uid, email: email.toLowerCase() }, { onConflict: 'uid,email' });
  res.json({ ok: true });
});

// ── 구글 플레이(앱) 결제 확인 ─────────────────────────────────────────────
//   앱이 { uid, productId, purchaseToken, bkey, year } 를 보내면 구글에 직접 물어보고, 진짜일 때만 엽니다.
//   상품(플레이 콘솔 · 한 번 사는 상품): kf_year 1년 이용권 · kf_saju 평생 사주 · kf_toj 토정비결
//   Render 환경변수: GOOGLE_PLAY_SERVICE_ACCOUNT (서비스 계정 JSON 통째로 — 부름·와파와 같은 것)
//                   FORTUNE_ANDROID_PACKAGE (기본 com.weaveapp.kfortune)
//   ⚠ 플레이 콘솔 → 사용자 및 권한 에서 그 서비스 계정에 이 앱의 "재무 데이터 보기 · 주문 관리" 권한을 줘야 합니다.
const ANDROID_PACKAGE = process.env.FORTUNE_ANDROID_PACKAGE || 'com.weaveapp.kfortune';
// 🏮 2026-12-16 Ask Dosa 앱(com.weaveapp.askdosa) — 상담 상품 8개, 이름은 ad_…  (환경변수 없이도 이 값으로 동작)
const DOSA_ANDROID_PACKAGE = process.env.DOSA_ANDROID_PACKAGE || 'com.weaveapp.askdosa';
const DOSA_IOS_BUNDLE = process.env.DOSA_IOS_BUNDLE || 'com.weaveapp.askdosa';
const isDosaSku = (id) => /^ad_/.test(String(id || ''));
const GP_PRODUCT = { kf_year: 'sub', kf_saju: 'saju', kf_toj: 'toj', kf_jdg: 'jdg', kf_jdgx: 'jdgx',
  kf_ctt1: 'ctt1', kf_ctt2: 'ctt2', kf_ctv1: 'ctv1', kf_ctv2: 'ctv2', kf_cvt1: 'cvt1', kf_cvt2: 'cvt2', kf_cvv1: 'cvv1', kf_cvv2: 'cvv2',
  ad_ctt1: 'ctt1', ad_ctt2: 'ctt2', ad_ctv1: 'ctv1', ad_ctv2: 'ctv2', ad_cvt1: 'cvt1', ad_cvt2: 'cvt2', ad_cvv1: 'cvv1', ad_cvv2: 'cvv2' };
let gTok = null, gUntil = 0;
async function googleToken() {
  const now = Math.floor(Date.now() / 1000);
  if (gTok && now < gUntil) return gTok;
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;
  if (!raw) throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT 없음');
  const sa = JSON.parse(raw);
  const b64u = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const unsigned = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(String(sa.private_key).replace(/\\n/g, '\n'));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64u(sig) }) });
  const d = await r.json();
  if (!d.access_token) throw new Error('구글 출입증 실패 ' + JSON.stringify(d).slice(0, 200));
  gTok = d.access_token; gUntil = now + 3300; return gTok;
}
router.post('/google/verify', async (req, res) => {
  const b = req.body || {};
  const kind = GP_PRODUCT[b.productId];
  if (!kind || !okUid(b.uid) || typeof b.purchaseToken !== 'string' || b.purchaseToken.length > 600) return res.status(400).json({ error: 'input' });
  if (kind !== 'sub' && !okBkey(b.bkey)) return res.status(400).json({ error: 'bkey' });
  if (kind === 'toj' && !(Number(b.year) >= 2020 && Number(b.year) <= 2100)) return res.status(400).json({ error: 'year' });
  if (isJdg(kind) && (!okDay(b.year) || JDG_TOPICS.indexOf(String(b.topic)) < 0)) return res.status(400).json({ error: 'jdg' });
  if (isCs(kind) && CS_ADV.indexOf(String(b.topic)) < 0) return res.status(400).json({ error: 'adv' });
  try {
    const tok = await googleToken();
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${isDosaSku(b.productId) ? DOSA_ANDROID_PACKAGE : ANDROID_PACKAGE}/purchases/products/${encodeURIComponent(b.productId)}/tokens/${encodeURIComponent(b.purchaseToken)}`;
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + tok } });
    if (!r.ok) { console.error('[fortune] 구글 확인 실패', r.status, (await r.text()).slice(0, 200)); return res.status(400).json({ error: 'google' }); }
    const g = await r.json();
    if (g.purchaseState !== 0) return res.status(400).json({ error: 'state', state: g.purchaseState });   // 0 결제됨 · 1 취소 · 2 대기
    if (g.obfuscatedExternalAccountId && g.obfuscatedExternalAccountId !== b.uid) return res.status(403).json({ error: 'owner' });
    const oid = 'GP:' + (g.orderId || b.purchaseToken.slice(0, 60));
    const { data: had } = await supabase.from('fortune_orders').select('status').eq('oid', oid).maybeSingle();
    if (!had) {
      const p = PRODUCTS[kind];
      const { error } = await supabase.from('fortune_orders').insert({
        oid, uid: b.uid, email: 'google-play@koreanfortune.kr', product: kind, bkey: kind === 'sub' ? null : b.bkey,
        year: kind === 'toj' || isJdg(kind) ? Number(b.year) : null, topic: isJdg(kind) || isCs(kind) ? String(b.topic) : null, method: g.purchaseType === 0 ? 'google_test' : 'google', amount: p.krw, currency: 'KRW', lang: String(b.lang || '').slice(0, 10),
        status: 'created', tid: b.purchaseToken.slice(0, 200) });
      if (error) { console.error('[fortune] 구글 주문 저장 실패', error.message); return res.status(500).json({ error: 'db' }); }
      if (isDosaSku(b.productId)) await supabase.from('fortune_orders').update({ site: 'dosa' }).eq('oid', oid).then(() => {}, () => {});   // 관리 통계: Ask Dosa
      await grant({ oid, uid: b.uid, product: kind, tid: g.orderId || null });
    }
    if (g.acknowledgementState === 0) {   // 앱이 "소비"하지 못해도 사흘 뒤 자동 환불되지 않게
      const a = await fetch(url + ':acknowledge', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: '{}' });
      if (!a.ok) console.error('[fortune] 구글 acknowledge 실패', (await a.text()).slice(0, 200));
    }
    res.json({ ok: true, orderId: g.orderId || null });
  } catch (e) { console.error('[fortune] 구글 확인 오류', e.message); res.status(500).json({ error: 'server' }); }
});

// ── 애플(아이폰 앱) 결제 확인 ──  2026-11-25
//   앱(StoreKit 2) → 화면 → POST /apple/verify { uid, transactionId, productId, bkey, year }
//   서버가 애플(App Store Server API)에 직접 거래를 물어보고, 진짜일 때만 엽니다.
//   열쇠는 알림로또·부름과 같은 「앱 내 구입 키」(APPLE_IAP_KEY_ID · APPLE_IAP_ISSUER_ID · APPLE_IAP_KEY_P8)를 그대로 씁니다.
const IOS_BUNDLE = process.env.FORTUNE_IOS_BUNDLE || 'com.weaveapp.kfortune';
const aJwt = {}, aAt = {};   // 앱(번들)마다 따로
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
function appleJwt(bid) {
  bid = bid || IOS_BUNDLE;
  const now = Math.floor(Date.now() / 1000);
  if (aJwt[bid] && now - aAt[bid] < 15 * 60) return aJwt[bid];
  const kid = (process.env.APPLE_IAP_KEY_ID || '').replace(/[^A-Za-z0-9]/g, '');
  const iss = (process.env.APPLE_IAP_ISSUER_ID || '').replace(/[^A-Za-z0-9-]/g, '');
  let p8 = (process.env.APPLE_IAP_KEY_P8 || '').replace(/\\n/g, '\n');
  if (!kid || !iss || !p8) throw new Error('애플 열쇠 환경변수가 없습니다');
  if (!/\n/.test(p8.trim())) {
    const body = p8.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
    p8 = '-----BEGIN PRIVATE KEY-----\n' + body.match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n';
  }
  const head = b64u(JSON.stringify({ alg: 'ES256', kid, typ: 'JWT' }));
  const claims = b64u(JSON.stringify({ iss, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1', bid }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + claims), { key: p8, dsaEncoding: 'ieee-p1363' });
  aJwt[bid] = head + '.' + claims + '.' + b64u(sig); aAt[bid] = now;
  return aJwt[bid];
}
const jwsBody = (j) => JSON.parse(Buffer.from((String(j || '').split('.')[1] || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
async function apple(path, bid) {
  let last = '';
  for (const host of ['https://api.storekit.itunes.apple.com', 'https://api.storekit-sandbox.itunes.apple.com']) {
    const r = await fetch(host + path, { headers: { Authorization: 'Bearer ' + appleJwt(bid) } });
    if (r.ok) { const b = await r.json(); if (b.status === undefined || b.status === 0) return b; last += ' status' + b.status; continue; }
    if (r.status === 401) aJwt[bid || IOS_BUNDLE] = null;
    last += ' ' + r.status;
  }
  throw new Error('애플 확인 실패' + last);
}
// 「누가 샀는지」(appAccountToken)는 UUID 여야 해서 기기 번호를 UUID 모양으로 바꿉니다 — 앱(AppDelegate.swift)과 같은 규칙
function accountUuid(uid) {
  let h = /^kf[0-9a-f]{32}$/.test(uid) ? uid.slice(2) : crypto.createHash('sha256').update(uid).digest('hex').slice(0, 32);
  return (h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20, 32)).toLowerCase();
}
router.post('/apple/verify', async (req, res) => {
  const b = req.body || {};
  const kind = GP_PRODUCT[b.productId];
  const txid = String(b.transactionId || '').replace(/^apple:/, '');
  if (!kind || !okUid(b.uid) || !/^\d{1,30}$/.test(txid)) return res.status(400).json({ error: 'input' });
  if (kind !== 'sub' && !okBkey(b.bkey)) return res.status(400).json({ error: 'bkey' });
  if (kind === 'toj' && !(Number(b.year) >= 2020 && Number(b.year) <= 2100)) return res.status(400).json({ error: 'year' });
  if (isJdg(kind) && (!okDay(b.year) || JDG_TOPICS.indexOf(String(b.topic)) < 0)) return res.status(400).json({ error: 'jdg' });
  if (isCs(kind) && CS_ADV.indexOf(String(b.topic)) < 0) return res.status(400).json({ error: 'adv' });
  try {
    const bid = isDosaSku(b.productId) ? DOSA_IOS_BUNDLE : IOS_BUNDLE;
    const tx = jwsBody((await apple('/inApps/v1/transactions/' + txid, bid)).signedTransactionInfo);
    if (tx.bundleId !== bid || tx.productId !== b.productId) return res.status(400).json({ error: 'mismatch' });
    if (tx.revocationDate) return res.status(400).json({ error: 'revoked' });
    if (tx.appAccountToken && tx.appAccountToken.toLowerCase() !== accountUuid(b.uid)) return res.status(403).json({ error: 'owner' });
    const oid = 'AP:' + tx.transactionId;
    const { data: had } = await supabase.from('fortune_orders').select('status').eq('oid', oid).maybeSingle();
    if (!had) {
      const p = PRODUCTS[kind];
      const { error } = await supabase.from('fortune_orders').insert({
        oid, uid: b.uid, email: GP_EMAIL, product: kind, bkey: kind === 'sub' ? null : b.bkey,
        year: kind === 'toj' || isJdg(kind) ? Number(b.year) : null, topic: isJdg(kind) || isCs(kind) ? String(b.topic) : null, method: tx.environment === 'Sandbox' ? 'apple_test' : 'apple', amount: p.krw, currency: 'KRW', lang: String(b.lang || '').slice(0, 10),
        status: 'created', tid: String(tx.originalTransactionId || tx.transactionId) });
      if (error) { console.error('[fortune] 애플 주문 저장 실패', error.message); return res.status(500).json({ error: 'db' }); }
      if (isDosaSku(b.productId)) await supabase.from('fortune_orders').update({ site: 'dosa' }).eq('oid', oid).then(() => {}, () => {});   // 관리 통계: Ask Dosa
      await grant({ oid, uid: b.uid, product: kind, tid: String(tx.transactionId) });
    }
    res.json({ ok: true, orderId: oid });
  } catch (e) { console.error('[fortune] 애플 확인 오류', e.message); res.status(500).json({ error: 'server' }); }
});
// 아이폰 구매 복원: 애플 영수증 메일의 주문 번호(M…)로 그 결제들을 찾아 이 기기에 이어 붙입니다
async function restoreApple(uid, orderId) {
  let b = await apple('/inApps/v1/lookup/' + encodeURIComponent(orderId)).catch(() => ({}));
  if (!(b.signedTransactions || []).length) b = await apple('/inApps/v1/lookup/' + encodeURIComponent(orderId), DOSA_IOS_BUNDLE).catch(() => ({}));   // Ask Dosa 앱 영수증
  const ids = (b.signedTransactions || []).map((j) => 'AP:' + jwsBody(j).transactionId);
  if (!ids.length) return false;
  const { data } = await supabase.from('fortune_orders').select('uid').in('oid', ids).eq('status', 'completed');
  const olds = [...new Set((data || []).map((o) => o.uid))].filter((u) => u !== uid);
  if (!data || !data.length) return false;
  for (const o of olds) {
    const { data: old } = await supabase.from('fortune_links').select('email').eq('uid', o);
    const rows = [{ uid, email: 'uid:' + o }].concat((old || []).filter((l) => l.email !== 'uid:' + uid).map((l) => ({ uid, email: l.email })));
    await supabase.from('fortune_links').upsert(rows, { onConflict: 'uid,email' });
  }
  return true;
}

// ── 공유 링크 (2026-12-15) — 보고 있는 운세 화면을 그대로 「보기 전용」 링크로 ──
//   POST /share  { html, lang, title, note, cls, uid } → { ok, id }
//   GET  /share/:id → { ok, html, lang, title, note, cls }   (koreanfortune.kr/s.html?id=… 가 읽어 갑니다)
//   ⚠ 받은 화면 글은 허락한 태그 · 속성만 남기고 모두 지웁니다(스크립트 · 링크 · 입력칸 · 외부 그림 X).
//     보는 쪽도 스크립트가 꺼진 칸(sandbox iframe)에 그리므로 이중으로 막힙니다.
//   180일 뒤 만료 · 한 곳(IP)에서 1시간 30개까지 · 크기 400KB까지.   표: fortune_shares (server/sql/fortune_share.sql)
const cheerio = require('cheerio');
const SHARE_DAYS = 180, SHARE_MAX = 400000, SHARE_PER_HOUR = 30;
const SH_TAGS = new Set(['div', 'span', 'p', 'b', 'strong', 'i', 'em', 'small', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'ul', 'ol', 'li',
  'section', 'article', 'header', 'footer', 'nav', 'main', 'aside', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'sup', 'sub',
  'mark', 'ruby', 'rt', 'rp', 'figure', 'figcaption', 'blockquote', 'details', 'summary', 'time', 'abbr', 'dl', 'dt', 'dd', 'u', 's',
  'svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'text', 'tspan', 'defs', 'lineargradient', 'radialgradient', 'stop', 'title', 'desc', 'clippath']);
const SH_DROP = new Set(['script', 'style', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'option', 'link', 'meta', 'base',
  'img', 'picture', 'source', 'audio', 'video', 'track', 'canvas', 'template', 'noscript', 'use', 'image', 'foreignobject', 'animate', 'set', 'animatetransform', 'animatemotion', 'a']);
const SH_ATTR = new Set(['class', 'style', 'role', 'lang', 'dir', 'colspan', 'rowspan', 'id', 'viewbox', 'width', 'height', 'fill', 'stroke', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'dx', 'dy',
  'points', 'transform', 'opacity', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'clip-rule', 'clip-path', 'text-anchor', 'font-size', 'font-weight', 'font-family',
  'dominant-baseline', 'offset', 'stop-color', 'stop-opacity', 'xmlns', 'preserveaspectratio', 'gradientunits', 'gradienttransform', 'open', 'datetime']);
const SH_BAD = /javascript:|vbscript:|data:|url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding/i;
function cleanShare(html) {
  const $ = cheerio.load(String(html || ''), null, false);
  $('*').each((_, el) => {
    const tag = String(el.name || '').toLowerCase();
    if (SH_DROP.has(tag)) {   // 링크(a)는 글자만 남기고, 나머지는 통째로
      if (tag === 'a') $(el).replaceWith($('<span></span>').attr('class', el.attribs.class || null).append($(el).contents()));
      else $(el).remove();
      return;
    }
    if (!SH_TAGS.has(tag)) { $(el).replaceWith($(el).contents()); return; }
    for (const name of Object.keys(el.attribs || {})) {
      const n = name.toLowerCase(), v = String(el.attribs[name] || '');
      if (!(SH_ATTR.has(n) || n.startsWith('aria-')) || SH_BAD.test(v) || (n === 'clip-path' && !/^url\(#/.test(v) && v !== 'none')) $(el).removeAttr(name);
    }
  });
  return $.html();
}
const shareHits = new Map();
function shareRate(ip) {
  const now = Date.now(), list = (shareHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (list.length >= SHARE_PER_HOUR) return false;
  list.push(now); shareHits.set(ip, list);
  if (shareHits.size > 5000) shareHits.clear();
  return true;
}
const cut = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);

router.post('/share', async (req, res) => {
  try {
    const b = req.body || {};
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    if (!shareRate(ip)) return res.status(429).json({ ok: false, error: 'rate' });
    if (typeof b.html !== 'string' || b.html.length < 20 || b.html.length > SHARE_MAX * 2) return res.status(400).json({ ok: false, error: 'html' });
    const html = cleanShare(b.html);
    if (html.length > SHARE_MAX) return res.status(413).json({ ok: false, error: 'size' });
    const id = crypto.randomBytes(9).toString('base64url');
    const row = { id, html, lang: cut(b.lang, 12).replace(/[^A-Za-z-]/g, '') || 'ko', title: cut(b.title, 120), note: cut(b.note, 120),
      cls: cut(b.cls, 80).replace(/[^a-z0-9 _-]/gi, ''), uid: okUid(b.uid) ? b.uid : null,
      expires_at: new Date(Date.now() + SHARE_DAYS * 864e5).toISOString() };
    const { error } = await supabase.from('fortune_shares').insert(row);
    if (error) { console.error('[share] insert', error.message); return res.status(500).json({ ok: false, error: 'db' }); }
    if (Math.random() < 0.02) supabase.from('fortune_shares').delete().lt('expires_at', new Date().toISOString()).then(() => {}, () => {});
    res.json({ ok: true, id, days: SHARE_DAYS });
  } catch (e) { console.error('[share]', e.message); res.status(500).json({ ok: false, error: 'server' }); }
});

router.get('/share/:id', async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9_-]{8,24}$/.test(id)) return res.status(404).json({ ok: false });
  const { data, error } = await supabase.from('fortune_shares').select('html,lang,title,note,cls,expires_at,created_at').eq('id', id).maybeSingle();
  if (error || !data || new Date(data.expires_at) < new Date()) return res.status(404).json({ ok: false });
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ ok: true, html: data.html, lang: data.lang, title: data.title, note: data.note, cls: data.cls, created_at: data.created_at, expires_at: data.expires_at });
});

module.exports = router;
