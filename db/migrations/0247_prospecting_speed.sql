-- Prospecting opened in 3 seconds in a CRM with a million contacts:
--   * Postgres never used more than one core for a view's query, because the
--     functions of the access rules were not marked as safe for it. The ones that
--     only read a setting now are. shared_ids runs before the cores split
--     (restricted). can_see stays as it was: it catches errors, which a
--     parallel worker may not do.
--   * Prospecting read every contact four times: for the tabs, for whether you
--     have leads, for the owners and for the boxes. One count by owner and
--     stage now does the first three.
--   * The number beside the title is gone. It stopped at the 2,000 leads the
--     table loads, and the stage tabs show the real ones.
-- Only in the view a CRM comes with, and only parts nobody changed.
-- Checked by db/tests/090_prospecting_speed.sql.

alter function rls.access() parallel safe;
alter function rls.owner_ids() parallel safe;
alter function rls.rule_ids() parallel safe;
alter function rls.all_objects() parallel safe;
alter function rls.hidden_properties() parallel safe;
alter function rls.creator_ids() parallel safe;
alter function rls.history_text(jsonb) parallel safe;
alter function rls.shared_ids(text) parallel restricted;

select set_config('crm.actor', 'system:migration', true);

do $do$
declare
  c_code constant text[][] := array[
    array[$x$  const mineQ = useQuery('my_count')
$x$, $x$  const countsQ = useQuery('counts')
$x$],
    array[$x$  const myCount = mineQ.data[0]?.n
$x$, $x$  // One count of all leads by owner and stage feeds the stage tabs, whether the
  // viewer has leads, and the owners who are no longer active users.
  const myCount = !me || (countsQ.loading && !countsQ.data.length) ? undefined
    : countsQ.data.reduce((n, r) => n + (r.stage && r.owner === me.id ? r.n : 0), 0)
$x$],
    array[$x$  const countsQ = useQuery('counts', filter)
$x$, $x$$x$],
    array[$x$  const counts = Object.fromEntries(countsQ.data.map((r) => [r.stage, r.n]))
$x$, $x$  const counts = {}
  for (const r of countsQ.data) {
    const inMode = shownMode === 'all' || (shownMode === 'mine' && r.owner === me?.id) ||
      (shownMode === 'id' && r.owner === ownerId) || (shownMode === 'none' && !r.owner)
    if (r.stage && inMode) counts[r.stage] = (counts[r.stage] || 0) + r.n
  }
  const owners = [...ownersQ.data]
  for (const r of countsQ.data) if (r.owner && !owners.some((u) => u.id === r.owner)) owners.push({ id: r.owner, name: r.owner_name || r.owner })
  owners.sort((a, b) => String(a.name).localeCompare(String(b.name)))
$x$],
    array[$x$...ownersQ.data.map((u) =>$x$, $x$...owners.map((u) =>$x$],
    array[$x$stage={stage} stages={stages} owners={ownersQ.data} me=$x$, $x$stage={stage} stages={stages} owners={owners} me=$x$],
    array[$x$stages={stages} owners={ownersQ.data} onClose=$x$, $x$stages={stages} owners={owners} onClose=$x$],
    array[$x$          <span className="muted lp-count">{rowsQ.loading && !rowsQ.data.length ? '' : `${shown.length} lead${shown.length === 1 ? '' : 's'}`}</span>
$x$, $x$$x$],
    array[$x$.lp-title .lp-count { flex: none; }
$x$, $x$$x$],
    array[$x${counts[s.value] ?? (countsQ.loading ? '' : 0)}$x$, $x${counts[s.value] ?? (countsQ.loading || !shownMode ? '' : 0)}$x$]
  ];
  c_old constant jsonb := jsonb_build_object(
    'owners', $x$select pc_0000_id as id, name from users where status = 'active' union select owner, owner__label from contacts where owner is not null order by 2$x$,
    'counts', $x$select ct.lifecycle_stage as stage, count(*) as n from contacts ct where ct.lifecycle_stage is not null and (:mode = 'all' or (:mode = 'mine' and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and (ct.owner = :me or not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)))) group by 1$x$,
    'my_count', $x$select count(*) as n from contacts ct where ct.owner = :me and ct.lifecycle_stage is not null$x$,
    'metrics', $x$with e as (select h.record_id, h.new_text as stage, min(timezone(:tz, h.changed_at))::date as d from property_history h join contacts ct on ct.pc_0010_id = h.record_id where h.object = 'contacts' and h.property = 'lifecycle_stage' and h.new_text in (:qual, :won) and (:mode = 'all' or (:mode = 'mine' and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and (ct.owner = :me or not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)))) group by 1, 2) select count(*) filter (where stage = :qual and d >= :y0::date and d < :mnext::date) as qual_year, count(*) filter (where stage = :qual and d >= :mlast::date and d < :mthis::date) as qual_last, count(*) filter (where stage = :qual and d >= :mthis::date and d < :mnext::date) as qual_this, count(*) filter (where stage = :won and d >= :y0::date and d < :mnext::date) as won_year, count(*) filter (where stage = :won and d >= :mlast::date and d < :mthis::date) as won_last, count(*) filter (where stage = :won and d >= :mthis::date and d < :mnext::date) as won_this from e$x$);
  c_metrics constant text := $x$with e as (select h.record_id, h.new_text as stage, min(timezone(:tz, h.changed_at))::date as d from property_history h where h.object = 'contacts' and h.property = 'lifecycle_stage' and h.new_text in (:qual, :won) and (:mode = 'all' or (:mode = 'auto' and not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)) or h.record_id in (select ct.pc_0010_id from contacts ct where (:mode in ('mine', 'auto') and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null))) group by 1, 2) select count(*) filter (where stage = :qual and d >= :y0::date and d < :mnext::date) as qual_year, count(*) filter (where stage = :qual and d >= :mlast::date and d < :mthis::date) as qual_last, count(*) filter (where stage = :qual and d >= :mthis::date and d < :mnext::date) as qual_this, count(*) filter (where stage = :won and d >= :y0::date and d < :mnext::date) as won_year, count(*) filter (where stage = :won and d >= :mlast::date and d < :mthis::date) as won_last, count(*) filter (where stage = :won and d >= :mthis::date and d < :mnext::date) as won_this from e$x$;
  c_counts constant text := $x$select ct.owner, min(ct.owner__label) as owner_name, ct.lifecycle_stage as stage, count(*) as n from contacts ct group by ct.owner, ct.lifecycle_stage$x$;
  c_owners constant text := $x$select pc_0000_id as id, name from users where status = 'active' order by 2$x$;
  v record;
  v_source text;
  v_queries jsonb;
  v_same boolean;
  i int;
  k text;
begin
  -- the boxes, wherever that query is the one the CRM came with
  update crm.pc_0055 set
    queries = case when queries::jsonb -> 'metrics' ->> 'sql' = c_old ->> 'metrics'
      then jsonb_pretty(jsonb_set(queries::jsonb, '{metrics,sql}', to_jsonb(c_metrics))) else queries end,
    draft_queries = case when draft_queries::jsonb -> 'metrics' ->> 'sql' = c_old ->> 'metrics'
      then jsonb_pretty(jsonb_set(draft_queries::jsonb, '{metrics,sql}', to_jsonb(c_metrics))) else draft_queries end
  where slug = 'prospecting-lead-stages' and created_by = 'system:migration'
    and c_old ->> 'metrics' in (queries::jsonb -> 'metrics' ->> 'sql', draft_queries::jsonb -> 'metrics' ->> 'sql');

  for v in select pc_0055_id as id, source, queries, draft_source, draft_queries from crm.pc_0055
           where slug = 'prospecting-lead-stages' and created_by = 'system:migration' loop
    -- the code and its queries change together or not at all
    continue when v.source is null or v.source is distinct from v.draft_source
      or v.queries::jsonb is distinct from v.draft_queries::jsonb;
    v_source := v.source;
    v_queries := v.queries::jsonb;
    v_same := true;
    for i in 1 .. array_length(c_code, 1) loop
      v_same := v_same and position(c_code[i][1] in v_source) > 0;
      v_source := replace(v_source, c_code[i][1], c_code[i][2]);
    end loop;
    foreach k in array array['owners', 'counts', 'my_count'] loop
      v_same := v_same and (v_queries -> k ->> 'sql') is not distinct from (c_old ->> k);
    end loop;
    continue when not v_same;
    v_queries := (v_queries - 'my_count') || jsonb_build_object(
      'owners', jsonb_build_object('sql', c_owners, 'params', '{}'::jsonb),
      'counts', jsonb_build_object('sql', c_counts, 'params', '{}'::jsonb));
    update crm.pc_0055 set source = v_source, draft_source = v_source,
      queries = jsonb_pretty(v_queries), draft_queries = jsonb_pretty(v_queries)
    where pc_0055_id = v.id;
  end loop;
end $do$;
