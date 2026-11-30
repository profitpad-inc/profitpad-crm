-- Properties that hold health information (PHI): the option "phi" (true or
-- false), allowed on every property type. On a computer the CRM shows a PHI
-- value hidden until the viewer points at it; phones and tablets show it
-- normally (web/src/lib/display.tsx).
-- It changes how the value is shown, not who may read it: roles and hidden
-- properties decide that, as for any property.
--
-- meta._validate_options (0129) is patched to take the key for every type.

do $m$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta._validate_options(text, jsonb)'::regprocedure);
  v_new := replace(v_def,
    $s$  for v_key, v_value in select * from jsonb_each(p_options) loop
    v_kind := v_spec ->> v_key;$s$,
    $s$  for v_key, v_value in select * from jsonb_each(p_options) loop
    -- health information, shown hidden until pointed at (0177): any type
    if v_key = 'phi' then
      if jsonb_typeof(v_value) <> 'boolean' then
        perform meta._fail(format('option "phi" has an invalid value: %s', v_value));
      end if;
      continue;
    end if;
    v_kind := v_spec ->> v_key;$s$);
  if v_new = v_def then raise exception '_validate_options patch did not apply'; end if;
  execute v_new;
end $m$;
