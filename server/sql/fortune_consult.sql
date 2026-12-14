-- =====================================================================
-- 한국전통운세 — AI 역술가 상담                                       2026-12-14
--   로또앱과 같은 Supabase(운세 결제표 fortune_orders 가 있는 곳) SQL Editor 에서 한 번 Run.
--   다시 돌려도 안전합니다. ⚠ 서버 새 코드를 올리기 "전에" 먼저 돌려 주세요.
--
--   상품 8가지 (손님:역술가 · 1 중급 / 2 상급)
--     ctt1 · ctt2  글:글      ctv1 · ctv2  글:음성
--     cvt1 · cvt2  음성:글    cvv1 · cvv2  음성:음성
--   주문의 bkey = 상담받는 사람, topic = 역술가
--
--   fortune_consults : 상담 한 번(주문 하나)마다 한 줄 — Supabase 함수 kf-consult 만 씁니다.
--     대화 내용(msgs)과 운세 자료(ctx)는 상담이 끝나고 30일 뒤 함수가 비웁니다.
-- =====================================================================
alter table public.fortune_orders drop constraint if exists fortune_orders_product_check;
alter table public.fortune_orders add constraint fortune_orders_product_check
  check (product in ('sub','saju','toj','move','lot50','lot100','jdg','jdgx',
                     'ctt1','ctt2','ctv1','ctv2','cvt1','cvt2','cvv1','cvv2'));

create table if not exists public.fortune_consults (
  oid         text primary key,                 -- fortune_orders.oid
  uid         text not null,                    -- 상담을 시작한 기기
  bkey        text,
  advisor     text not null,
  mode        text not null check (mode in ('tt','tv','vt','vv')),
  tier        int  not null check (tier in (1,2)),
  lang        text,
  ctx         jsonb,                            -- 앱이 계산한 운세 자료(사주 · 올해 · 오늘 …)
  msgs        jsonb not null default '[]'::jsonb,
  q_used      int  not null default 0,
  q_max       int  not null default 20,
  voice_n     int  not null default 0,          -- 목소리로 만든 횟수(같은 답 다시 듣기 포함)
  tok_in      int  not null default 0,
  tok_out     int  not null default 0,
  started_at  timestamptz not null default now(),
  ends_at     timestamptz not null,
  closed_at   timestamptz,
  purged_at   timestamptz
);
create index if not exists fortune_consults_uid on public.fortune_consults (uid);

-- 질문 한 번 자리 잡기(동시에 두 번 눌러도 20회를 넘지 않게) — 성공하면 새 q_used, 아니면 null
create or replace function public.kf_consult_take(p_oid text)
returns int language sql security definer set search_path = public as $$
  update public.fortune_consults
     set q_used = q_used + 1
   where oid = p_oid and closed_at is null and ends_at > now() and q_used < q_max
  returning q_used;
$$;

alter table public.fortune_consults enable row level security;   -- 정책 없음 = 앱(anon)은 못 읽음, 함수(service_role)만
revoke all on public.fortune_consults from anon, authenticated;
grant all on public.fortune_consults to service_role;
revoke all on function public.kf_consult_take(text) from public, anon, authenticated;
grant execute on function public.kf_consult_take(text) to service_role;
