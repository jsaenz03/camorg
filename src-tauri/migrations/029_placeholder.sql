-- Reserved numbering (migration 029).
--
-- Version 29 was consumed on some databases by a since-reverted
-- "per-patient folders" experiment (built 24 Dec 2026, never shipped in a
-- stable release). This no-op keeps the repo's migration versions contiguous
-- — on databases that never saw that build it simply runs and does nothing;
-- on ones that did, their recorded version-29 row already covers it and this
-- is skipped. The real migration lives in 030.
SELECT 1;
