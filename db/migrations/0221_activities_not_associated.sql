-- Calls, emails, text messages, notes, tasks, signing requests and form
-- submissions are activities on other records: they are never associated with
-- each other. Until now signing requests could be associated with calls, emails,
-- notes and tasks, and form submissions with calls, emails, notes, tasks and
-- other submissions (a booked meeting with its submissions).
--
-- DESTRUCTIVE: the associations of these pairs made before are deleted for good
-- (the user's decision, 2026-12-24). The records themselves are not touched, and
-- each one's history keeps a line for the association it lost.

-- Same as 0207, plus the rule above.
create or replace function meta.association_allowed(p_a text, p_b text) returns boolean
language sql immutable as $$
  select case
    when 'pc_0034' in (p_a, p_b) then least(p_a, p_b) <> greatest(p_a, p_b)
      and (case when p_a = 'pc_0034' then p_b else p_a end) in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0061', 'pc_0063')
    when p_a in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0067', 'pc_0069')
      and p_b in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0067', 'pc_0069') then false
    when least(p_a, p_b) = 'pc_0022' and greatest(p_a, p_b) = 'pc_0053' then false
    when 'pc_0000' in (p_a, p_b) then least(p_a, p_b) = 'pc_0000' and greatest(p_a, p_b) = 'pc_0006'
    when 'pc_0064' in (p_a, p_b) then least(p_a, p_b) = 'pc_0058' and greatest(p_a, p_b) = 'pc_0064'
    when 'pc_0066' in (p_a, p_b) then false
    when 'pc_0068' in (p_a, p_b) then false
    when 'pc_0069' in (p_a, p_b) then least(p_a, p_b) = 'pc_0010' and greatest(p_a, p_b) = 'pc_0069'
    when p_a = 'pc_0067' then p_b in ('pc_0010', 'pc_0011', 'pc_0012', 'pc_0050')
    when p_b = 'pc_0067' then p_a in ('pc_0010', 'pc_0011', 'pc_0012', 'pc_0050')
    when p_a = 'pc_0051' then p_b = 'pc_0058'
    when p_b = 'pc_0051' then p_a = 'pc_0058'
    when p_a = 'pc_0058' then p_b = 'pc_0031'
    when p_b = 'pc_0058' then p_a = 'pc_0031'
    when 'pc_0055' in (p_a, p_b) then false
    when 'pc_0059' in (p_a, p_b) then false
    when 'pc_0065' in (p_a, p_b) then false
    when p_a = 'pc_0056' then p_b in ('pc_0010', 'pc_0011', 'pc_0060', 'pc_0061')
    when p_b = 'pc_0056' then p_a in ('pc_0010', 'pc_0011', 'pc_0060', 'pc_0061')
    when p_a = 'pc_0057' then p_b = 'pc_0022'
    when p_b = 'pc_0057' then p_a = 'pc_0022'
    when p_a = 'pc_0020' then p_b = 'pc_0021' or meta.is_line_parent(p_b)
    when p_b = 'pc_0020' then p_a = 'pc_0021' or meta.is_line_parent(p_a)
    when p_a in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033') then p_b not in (
      'pc_0020', 'pc_0052', 'pc_0060', 'pc_0061', 'pc_0062', 'pc_0063', 'pc_0025', 'pc_0022', 'pc_0024', 'pc_0023')
    when p_b in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033') then p_a not in (
      'pc_0020', 'pc_0052', 'pc_0060', 'pc_0061', 'pc_0062', 'pc_0063', 'pc_0025', 'pc_0022', 'pc_0024', 'pc_0023')
    else true
  end
$$;

delete from crm.pc_0005
where from_object_type in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0067', 'pc_0069')
  and to_object_type in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0067', 'pc_0069');

-- the API's registry reloads (associates_with)
select meta._log_change('update_association', 'pc_0053', null, '{"not_associated_with": ["calls", "emails", "sms_messages", "notes", "tasks", "signing_requests", "form_submissions"]}');
