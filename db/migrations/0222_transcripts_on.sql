-- Call transcripts are on unless an admin turns them off (0216 had them off to
-- begin with). They still only happen once calling is on and a call is recorded
-- or a voicemail is left. CRMs that have calling already get them too: the
-- switch was a day old and off everywhere without anyone having chosen it.

alter table auth.call_settings alter column transcripts set default true;
update auth.call_settings set transcripts = true where not transcripts;
