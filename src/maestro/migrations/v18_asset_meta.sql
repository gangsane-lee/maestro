-- v18: 자산 메타 — 기관(은행/증권) + 구분(현재/노후)
-- institution: KB·신한·미래에셋 등 보유 기관. horizon: current(현재)/retirement(노후).
ALTER TABLE assets ADD COLUMN institution TEXT DEFAULT '';
ALTER TABLE assets ADD COLUMN horizon TEXT DEFAULT 'current';
