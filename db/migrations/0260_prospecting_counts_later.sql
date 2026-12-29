-- Prospecting shows once its leads are there: the counts on the stage tabs, the
-- slowest query with many contacts, follow (hold: false, web/src/view-runtime/kit.tsx).
-- Until they are, the leads themselves say whether the viewer sees their own
-- or everyone's, so no button or column changes when the counts arrive.
-- Only where that code is the one the CRM came with.
-- Checked by db/tests/101_prospecting_counts_later.sql.
-- pcrm:online

select set_config('crm.actor', 'system:migration', true);

do $do$
declare
  c_code constant text[][] := array[
    array[$x$  const shownMode = mode === 'auto' ? (myCount === 0 ? 'all' : myCount > 0 ? 'mine' : '') : mode
$x$, $x$$x$],
    array[$x$useQuery('counts')$x$, $x$useQuery('counts', {}, { hold: false })$x$],
    array[$x$  const rowsQ = useQuery('rows', { ...filter, stage: stageArg })
$x$, $x$  const rowsQ = useQuery('rows', { ...filter, stage: stageArg })
  // The page shows before the counts are there. Until then the leads say what
  // 'auto' came to: they are all the viewer's own, or none of them is.
  const autoMode = myCount !== undefined ? (myCount ? 'mine' : 'all')
    : rowsQ.loading || !rowsQ.data.length ? '' : me && rowsQ.data[0].owner === me.id ? 'mine' : 'all'
  const shownMode = mode === 'auto' ? autoMode : mode
$x$]
  ];
  v record;
  v_source text;
  v_draft text;
  v_source_ok boolean;
  v_draft_ok boolean;
begin
  for v in select pc_0055_id as id, source, draft_source from crm.pc_0055
           where slug = 'prospecting-lead-stages' and created_by = 'system:migration' loop
    v_source := v.source;
    v_draft := v.draft_source;
    v_source_ok := v_source is not null;
    v_draft_ok := v_draft is not null;
    -- all of the code changes or none of it
    for i in 1 .. array_length(c_code, 1) loop
      v_source_ok := v_source_ok and position(c_code[i][1] in v_source) > 0;
      v_draft_ok := v_draft_ok and position(c_code[i][1] in v_draft) > 0;
      v_source := replace(v_source, c_code[i][1], c_code[i][2]);
      v_draft := replace(v_draft, c_code[i][1], c_code[i][2]);
    end loop;
    continue when not (v_source_ok or v_draft_ok);
    update crm.pc_0055 set
      source = case when v_source_ok then v_source else source end,
      draft_source = case when v_draft_ok then v_draft else draft_source end
    where pc_0055_id = v.id;
  end loop;
end $do$;
