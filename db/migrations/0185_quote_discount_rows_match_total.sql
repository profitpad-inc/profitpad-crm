-- The Standard quote template printed its Subtotal and Discount rows (0104)
-- whenever a discount was set, even when the quote's amount was not the
-- subtotal less that discount (the user cancelled "Update amounts?", or typed
-- an amount by hand). The customer then saw a discount the total did not
-- reflect. Now the rows show only while the total is the subtotal less the
-- discount (to within a cent), and the Discount row prints the difference
-- between the subtotal and the total, so the printed rows always add up.
--
-- Only built-in quote templates that still have the 0104 block unchanged are
-- updated, published source and draft alike; edited copies are left alone.
-- The update is recorded in the template's history like any other edit.

do $$
declare
  v_old_if text := E'  {%- if disc != 0 and lines.size > 0 %}\n';
  v_new_if text := E'  {%- assign shown = sub | minus: disc -%}\n'
    || E'  {%- assign gap = total | minus: shown | abs -%}\n'
    || E'  {%- if disc != 0 and lines.size > 0 and gap < 0.015 %}\n';
  v_old_row text := E'<span>-{{ disc | money: cur }}</span>';
  v_new_row text := E'<span>-{{ sub | minus: total | money: cur }}</span>';
begin
  update crm.pc_0057
  set source = replace(replace(source, v_old_if, v_new_if), v_old_row, v_new_row)
  where is_builtin @> '{true}' and object @> '{quotes}'
    and strpos(source, v_old_if) > 0 and strpos(source, v_old_row) > 0;
  update crm.pc_0057
  set draft_source = replace(replace(draft_source, v_old_if, v_new_if), v_old_row, v_new_row)
  where is_builtin @> '{true}' and object @> '{quotes}'
    and strpos(draft_source, v_old_if) > 0 and strpos(draft_source, v_old_row) > 0;
end $$;
