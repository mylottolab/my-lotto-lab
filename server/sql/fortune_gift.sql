-- =====================================================================
-- 한국전통운세 선물 (2026-12-24) — 로또앱(한국전통운세) Supabase SQL Editor 에서 한 번 Run
--   웹(koreanfortune.kr/gift.html)에서 「1년 이용권」을 선물로 사면 선물 번호가 생기고,
--   받는 분이 번호를 열어 자기 이메일을 적으면 그 이메일로 이용권이 열립니다(앱에서는 「구매 복원」에 이메일 + 선물 번호).
--   서버(routes/fortune_pay.js)만 읽고 씁니다. 다시 돌려도 안전합니다.
-- =====================================================================
create table if not exists public.fortune_gifts (
  code           text primary key,            -- 선물 번호 = 받은 뒤 주문번호(구매 복원에 씀)
  oid            text not null unique,        -- 결제 주문번호 KG_…
  product        text not null,
  amount         int  not null,
  buyer_email    text not null,
  sender         text,
  message        text,
  req_memo       text,                         -- 🛠 위브에 맡기기
  status         text not null default 'created' check (status in ('created', 'paid', 'redeemed', 'canceled')),
  tid            text,
  redeemed_email text,
  redeemed_uid   text,
  created_at     timestamptz not null default now(),
  paid_at        timestamptz,
  redeemed_at    timestamptz
);
alter table public.fortune_gifts enable row level security;   -- 화면은 직접 읽지 않음(서버만)
select 'fortune gift ok' as result;
