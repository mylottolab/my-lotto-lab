-- =====================================================================
-- 한국전통운세 — 종합판단운세(기본형 · 상세형) 받을 수 있게           2026-12-14
--   로또앱과 같은 Supabase(운세 결제표 fortune_orders 가 있는 곳) SQL Editor 에서 한 번 Run.
--   다시 돌려도 안전합니다. ⚠ 서버 새 코드를 올리기 "전에" 먼저 돌려 주세요.
--   jdg  : 종합판단운세 기본형 (year = 그날 YYYYMMDD, topic = 사안)
--   jdgx : 종합판단운세 상세형
-- =====================================================================
alter table public.fortune_orders add column if not exists topic text;
alter table public.fortune_orders drop constraint if exists fortune_orders_product_check;
alter table public.fortune_orders add constraint fortune_orders_product_check
  check (product in ('sub','saju','toj','move','lot50','lot100','jdg','jdgx'));
