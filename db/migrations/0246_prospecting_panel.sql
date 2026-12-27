-- Prospecting: two waits less in its side panel, and a switch that keeps its size:
--   * The SMS tab was drawn anew, and loaded, each time it was opened. It now
--     stays, only hidden, like the Emails tab beside it.
--   * The created date came with the board's row but the updated date only with
--     the lead's own query, so it showed a moment later. The row now has both.
--   * My leads / All owners went bold when picked, which moved the one beside it.
--     The Deals board's switch did the same.
-- Only in the views a CRM comes with, and only where that code was not changed.
-- Checked by db/tests/089_prospecting_panel.sql.

select set_config('crm.actor', 'system:migration', true);

do $$
declare
  c_sms constant text := $s${tab === 'sms' && <RecordTabs object={OBJECT} id={id} tabs="sms" />}$s$;
  c_sms_kept constant text := $s$<RecordTabs object={OBJECT} id={id} tabs="sms" hidden={tab !== 'sms'} />$s$;
  c_note constant text := $s$Emails stays, only hidden,
          so an email being written survives a look at another tab.$s$;
  c_note_new constant text := $s$Both stay, only hidden,
          so they load once and a message being written survives a look at another tab.$s$;
  c_on constant text := '.lp-seg button.on { background: var(--page-background); color: var(--text); font-weight: 600; ';
  c_on_new constant text := '.lp-seg button.on { background: var(--page-background); color: var(--text); ';
  c_row constant text := 'ct.job_title, ct.created_at, (select max(h.changed_at)';
  c_row_new constant text := 'ct.job_title, ct.created_at, ct.updated_at, (select max(h.changed_at)';
begin
  update crm.pc_0055 set
    source = replace(replace(replace(source, c_sms, c_sms_kept), c_note, c_note_new), c_on, c_on_new),
    draft_source = replace(replace(replace(draft_source, c_sms, c_sms_kept), c_note, c_note_new), c_on, c_on_new),
    queries = replace(queries, c_row, c_row_new),
    draft_queries = replace(draft_queries, c_row, c_row_new)
  where slug = 'prospecting-lead-stages' and created_by = 'system:migration'
    and (position(c_on in coalesce(source, '') || coalesce(draft_source, '')) > 0
      or position(c_sms in coalesce(source, '') || coalesce(draft_source, '')) > 0
      or position(c_row in coalesce(queries, '') || coalesce(draft_queries, '')) > 0);
  update crm.pc_0055 set
    source = replace(source, replace(c_on, '.lp-seg', '.db-seg'), replace(c_on_new, '.lp-seg', '.db-seg')),
    draft_source = replace(draft_source, replace(c_on, '.lp-seg', '.db-seg'), replace(c_on_new, '.lp-seg', '.db-seg'))
  where slug = 'deals-board' and created_by = 'system:migration'
    and position(replace(c_on, '.lp-seg', '.db-seg') in coalesce(source, '') || coalesce(draft_source, '')) > 0;
end $$;
