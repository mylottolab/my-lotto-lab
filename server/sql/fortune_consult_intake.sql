-- =====================================================================
-- 한국전통운세 · 역술가의 집 — AI 상담 「번호표 · 접수지 · 문서 올리기」 (2026-12-15)
--   로또앱과 같은 Supabase(fortune_orders · fortune_consults 가 있는 곳)에서 한 번 실행합니다.
--   kf-consult 함수가 이 표를 씁니다(앱은 직접 못 읽음).
-- =====================================================================
create table if not exists public.fortune_consult_intake (
  oid         text primary key,                 -- fortune_orders.oid
  ticket      int  not null,                    -- 그날(한국 시간) 들어온 순번 = 번호표
  day         date not null,                    -- 번호표 날짜(한국 시간)
  intake      jsonb,                            -- 접수지(태어난 곳 · 고민 종류 · 문의 사항)
  ctx         jsonb,                            -- 접수할 때 앱이 계산한 운세 자료
  lang        text,
  docs        jsonb not null default '[]'::jsonb, -- 올린 문서에서 읽어 낸 요약 글(원본 파일은 저장하지 않음)
  opening     text,                             -- 기다리는 동안 미리 만든 첫 풀이
  tok_in      int  not null default 0,
  tok_out     int  not null default 0,
  created_at  timestamptz not null default now(),
  submitted_at timestamptz,
  ready_at    timestamptz
);
create index if not exists fortune_consult_intake_day on public.fortune_consult_intake (day);

alter table public.fortune_consult_intake enable row level security;   -- 정책 없음 = 함수(service_role)만
revoke all on public.fortune_consult_intake from anon, authenticated;
grant all on public.fortune_consult_intake to service_role;
