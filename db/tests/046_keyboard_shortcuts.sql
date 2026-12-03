-- Keyboard shortcuts (0191): key rules, targets, shared and personal keys.
-- Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
begin
  perform set_config('crm.actor', 'test', true);

  insert into ui.keyboard_shortcuts (keys, label, target, shared) values ('g c', 'Contacts', '/objects/contacts', true);
  begin
    insert into ui.keyboard_shortcuts (keys, label, target, shared, owner_user_id) values ('g c', 'Again', '/', true, 'bbbbbbbbbb');
    raise exception 'shared keys are unique';
  exception when unique_violation then null;
  end;
  -- a personal one may reuse shared keys (it replaces it for its owner)
  insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('g c', 'Mine', '/objects/companies', 'aaaaaaaaaa');
  insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('g c', 'Theirs', '/', 'bbbbbbbbbb');
  begin
    insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('g c', 'Mine again', '/', 'aaaaaaaaaa');
    raise exception 'a user''s personal keys are unique';
  exception when unique_violation then null;
  end;
  begin
    insert into ui.keyboard_shortcuts (keys, label, target) values ('alt+d', 'Nobody''s', '/');
    raise exception 'a personal shortcut needs an owner';
  exception when check_violation then null;
  end;

  -- keys
  insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('alt+d', 'Deals', '/objects/deals', 'aaaaaaaaaa');
  insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('alt+shift+7', 'Seven', '/', 'aaaaaaaaaa');
  begin
    insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('ctrl+d', 'Bad', '/', 'aaaaaaaaaa');
    raise exception 'only alt combinations';
  exception when check_violation then null;
  end;
  begin
    insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('x', 'Bad', '/', 'aaaaaaaaaa');
    raise exception 'one plain key is not a shortcut';
  exception when check_violation then null;
  end;

  -- targets
  insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('w w', 'Site', 'https://example.com/a', 'aaaaaaaaaa');
  begin
    insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('w x', 'Bad', '//evil.example', 'aaaaaaaaaa');
    raise exception 'protocol-relative targets are refused';
  exception when check_violation then null;
  end;
  begin
    insert into ui.keyboard_shortcuts (keys, label, target, owner_user_id) values ('w y', 'Bad', 'javascript:alert(1)', 'aaaaaaaaaa');
    raise exception 'script targets are refused';
  exception when check_violation then null;
  end;

  raise notice 'ok keyboard shortcuts';
end
$t$;

rollback;
