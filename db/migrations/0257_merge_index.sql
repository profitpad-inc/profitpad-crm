-- Merging two records also moves everything merged into the loser earlier over
-- to the winner (meta.merge_records). Nothing helped to find those records, so
-- each merge read the whole table: 0.25 s of a 0.35 s merge at a million
-- contacts. A small index of the merged records alone, on new objects here and
-- on the ones there are in migration 0259, which builds them while people work.
-- Checked by db/tests/100_merge_index_option_order.sql.
-- pcrm:online

do $do$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta._create_object_table(text,text,text,text,text,text)'::regprocedure);
  v_new := replace(v_def, $s$    format('grant select on crm.%I to pc_api', p_code),$s$,
    $s$    format('create index %I on crm.%I (merged_into_id) where merged_into_id is not null', p_code || '_merged_into_idx', p_code),
    format('grant select on crm.%I to pc_api', p_code),$s$);
  if v_new = v_def then raise exception '_create_object_table merge index patch did not apply'; end if;
  execute v_new;
end $do$;
