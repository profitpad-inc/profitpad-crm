-- Migration 0260: Prospecting shows before its counts, the published code and
-- the draft alike, and a changed view is left alone. Rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare v record;
begin
  perform set_config('crm.actor', 'test', true);
  select source, draft_source into strict v from crm.pc_0055 where slug = 'prospecting-lead-stages' and created_by = 'system:migration';
  if v.source is distinct from v.draft_source then raise exception 'the draft and the published code differ'; end if;
  if position($x$useQuery('counts', {}, { hold: false })$x$ in v.source) = 0 then raise exception 'the counts still hold the page'; end if;
  if (length(v.source) - length(replace(v.source, 'const shownMode =', ''))) <> length('const shownMode =') then raise exception 'shownMode is not there once'; end if;
  if position('const shownMode =' in v.source) < position('const rowsQ =' in v.source) then raise exception 'shownMode comes before the leads it reads'; end if;
  raise notice 'ok prospecting counts later';
end $t$;

update crm.pc_0055 set source = $x$useQuery('counts')$x$, draft_source = $x$useQuery('counts') // mine$x$ where slug = 'prospecting-lead-stages';
\ir ../migrations/0260_prospecting_counts_later.sql
do $t$ begin
  if (select source || draft_source from crm.pc_0055 where slug = 'prospecting-lead-stages') <> $x$useQuery('counts')useQuery('counts') // mine$x$ then raise exception 'a changed view was touched'; end if;
end $t$;
rollback;
