-- Stress test data: placeholder users, so that record owners 0000000002 to 0000000008 exist. (User 0000000001 is the CRM's own Automations user, which cannot own records.) Run once, before the other loaders.
-- They have no email, so nobody can sign in as them and no invitation is sent. cleanup.sql removes them.
begin;
set local crm.actor = 'system:stress_test';
set local crm.source = 'stress_test';
insert into crm.pc_0000 (name, first_name, last_name, notify_mentions, notify_tasks, email_autolog)
select 'Stress Owner ' || g, 'Stress', 'Owner ' || g, '{off}', '{off}', '{off}'
from generate_series(1, 7 - (select count(*)::int from crm.pc_0000 where pc_0000_id between '0000000002' and '0000000008')) g;
do $$ begin
  if (select count(*) from crm.pc_0000 where pc_0000_id between '0000000002' and '0000000008' and record_status = 'active') <> 7 then
    raise exception 'users 0000000002 to 0000000008 are not all there: change the owner expression in load_*.sql instead';
  end if;
end $$;
commit;
