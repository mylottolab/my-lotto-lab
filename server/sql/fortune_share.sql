-- =====================================================================
-- 한국전통운세 — 공유 링크(보고 있는 운세 화면을 「보기 전용」으로)        2026-12-15
--   로또앱과 같은 Supabase(mylottolab) SQL Editor 에서 한 번 Run. 다시 돌려도 안전합니다.
--   ⚠ 서버 새 코드를 올리기 "전에" 먼저 돌려 주세요(없으면 공유 링크 만들기만 실패하고 다른 기능은 그대로).
--
--   html  : 서버가 허락한 태그 · 속성만 남긴 화면 글(스크립트 · 링크 · 입력칸 없음)
--   180일 뒤 만료 — 서버가 가끔 지웁니다.
-- =====================================================================
create table if not exists public.fortune_shares (
  id          text primary key,
  html        text not null,
  lang        text,
  title       text,
  note        text,
  cls         text,
  uid         text,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists fortune_shares_exp on public.fortune_shares (expires_at);

alter table public.fortune_shares enable row level security;   -- 정책 없음 = 앱(anon)은 못 읽음, 서버(service_role)만
revoke all on public.fortune_shares from anon, authenticated;
grant all on public.fortune_shares to service_role;
