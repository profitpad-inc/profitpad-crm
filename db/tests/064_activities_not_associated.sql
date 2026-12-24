-- Activities are never associated with each other (0221); what else each one
-- may be associated with is unchanged.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_acts text[] := array['pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0067', 'pc_0069'];
  a text;
  b text;
begin
  foreach a in array v_acts loop
    foreach b in array v_acts loop
      if meta.association_allowed(a, b) then raise exception '% and % may be associated', a, b; end if;
    end loop;
    if not (meta.association_allowed(a, 'pc_0010') and meta.association_allowed('pc_0010', a)) then raise exception '% lost contacts', a; end if;
    if a <> 'pc_0069' and not (meta.association_allowed(a, 'pc_0012') and meta.association_allowed('pc_0050', a)) then raise exception '% lost deals or files', a; end if;
  end loop;
  -- comments, forms, booking pages and campaigns keep theirs
  if not (meta.association_allowed('pc_0034', 'pc_0053') and meta.association_allowed('pc_0052', 'pc_0053')
    and meta.association_allowed('pc_0053', 'pc_0054') and meta.association_allowed('pc_0030', 'pc_0054')
    and meta.association_allowed('pc_0058', 'pc_0031')) then
    raise exception 'another association rule changed';
  end if;
end $t$;

rollback;
\echo activities not associated tests passed
