-- view_data.associations was too slow for custom views in a CRM with millions
-- of associations: "where object = 'contacts' and other_object = 'companies'
-- and record_id = ..." read the whole table for each record. It read
-- crm.associations_both, which joins the labels inside each half of its union,
-- and Postgres cannot pass the object found by name into such a half, so
-- pc_0005_from_idx and pc_0005_to_idx (which start with the object) were no use.
--
-- Same rows, same columns, same access check (migration 0175). The union now
-- holds only crm.pc_0005 and the joins come after it. The label join is a left
-- join so that queries that do not read the label skip it: every association
-- has a label (foreign key), so no row changes.

create or replace view view_data.associations as
 select a.association_id,
    a.label_id,
    case when a.side = 'from' then l.label else coalesce(l.inverse_label, l.label) end as label,
    a.object_type_id,
    a.record_id,
    a.other_object_type_id,
    a.other_record_id,
    a.side,
    a.created_at,
    o.api_name as object,
    oo.api_name as other_object
   from (
     select pc_0005_id as association_id, label_id,
        from_object_type as object_type_id, from_id as record_id,
        to_object_type as other_object_type_id, to_id as other_record_id,
        'from'::text as side, created_at
       from crm.pc_0005
     union all
     select pc_0005_id, label_id, to_object_type, to_id, from_object_type, from_id, 'to'::text, created_at
       from crm.pc_0005
   ) a
     left join meta.pc_0004 l on l.pc_0004_id = a.label_id
     join meta.pc_0001 o on o.object_type_id = a.object_type_id
     join meta.pc_0001 oo on oo.object_type_id = a.other_object_type_id
  where rls.can_see(a.object_type_id, a.record_id) and rls.can_see(a.other_object_type_id, a.other_record_id);
