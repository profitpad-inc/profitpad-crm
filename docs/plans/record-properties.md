# Record properties (a property whose value is records of an object)

Status: possible later feature, not decided (2026-12-03). Nothing is built. Line numbers below were correct on 2026-12-03 and will drift.

## Context

Several clients have asked for a property that is a single or multi select dropdown of specific records of an object (the same object or another), usually limited by conditions (e.g. "Companies where Type is Vendor"). Today the only way to relate records is an association card, which does not show in the properties panel, create dialog, table columns, filters, forms or automations the way a property does.

Decisions made with the user:
- **Association-backed.** The values are associations in `crm.pc_0005` under a label the property owns. The target record sees the inverse side, and merge, archive and history keep working.
- **Static conditions only in v1.** These are filter groups on the target object, in the same shape as table `?filters=`. Conditions that depend on the current record come later.
- **Conditions enforced everywhere:** API, imports, automations (REST) and MCP.
- **v1 surfaces:** record page and create dialog, tables and filters, forms, automations and MCP.

## Design

### Storage: associations are the source of truth, plus a cache column
Every consumer assumes one property is one column (`selectList`, `planWrite`, `compileFilter`, merge, delete, views, `_refresh_views`, sharing-rule `_compile_filter`). So a `record` property **does get a column**: `text[]` of target record ids, read-only to `pc_api` like calculations are, and kept in sync by a trigger on `crm.pc_0005` (insert, delete, and label changes). Associations stay authoritative. The column is a denormalised cache, so table display, filters (`contains`/`in`/`has_property` on arrays), lists, views and MCP reads work through existing array paths.

### Database (new migration `db/migrations/0194_record_properties.sql`)
- `meta.pc_0004` gets a new column, `property_id`: the owning property, unique, null for normal labels.
- `meta.pc_0002`: add `record` to `pc_0002_type_check`, to `meta._column_type` (`text[]`), and to `meta._validate_options` with these options:
  - `target_object` (required, fixed after create)
  - `single_value` (boolean)
  - `conditions` (filter groups JSON, validated in the API)
  - `inverse_label` (text shown on the target side)
- Patch `meta.create_property`'s type list (string-replace precedent: `0129_multi_email_phone.sql:427-435`). For `record`, it also calls `meta.create_association_label(from, target, <property label>, <inverse>, false, single ? 1 : null, null, 'custom')` and stores `property_id` on the label. It refuses pairs that `meta.association_allowed` rejects, or that are system-only.
- `meta.update_property`:
  - Renaming the property renames its label.
  - Switching `single_value` on updates `max_to_per_from` through `meta.update_association_label`, which already refuses when a record has more than one value.
  - Changing `target_object` is refused.
- Archive, unarchive and delete property also archive, unarchive or delete the owned label. Deleting a label already removes its associations; verify this in `delete_property` and add it if missing.
- `meta.update_association_label` and the Settings > Association labels path refuse direct edits to a property-owned label. Its name and limits follow the property.
- Sync trigger on `crm.pc_0005` (after insert/delete): when the row's label has a `property_id`, recompute the cache column on the from-record with `array_agg(to_id)` over active associations of that label. For a same-object non-symmetric label only the from side owns the property.
- `meta.merge_records` (`0170_association_naming.sql:171`) skips `record` columns in its coalesce list (treat them like `calculation`). Associations already move to the winner, and the trigger refreshes the cache.
- `meta.delete_record` nulling is fine as is. History: association history rows already carry `label_id`. Add nothing in SQL; the API and UI map the label to the property.
- Archived target records: the cache keeps only active targets, so archiving a target refreshes the cache through a trigger on status change. If that is costly, filter at read time instead; decide during implementation, and prefer the read-time filter if a status trigger would touch every object table.

### API
- `api/src/registry.ts:52` and `api/src/values.ts`: add a `record` type. `fromDb` returns a string for single and an array for multi. `toDb` is not used, because writes are diverted.
- `api/src/records.ts` `planWrite` (~397): pull `record` properties out of the column write. They become a `CreateExtra`-style post-step (precedent `onCreate`, records.ts:462-473) that diffs the current associations under the owned label and calls `meta.associate` / `meta.dissociate`. This runs for create, update and bulk update in the same transaction.
- New `api/src/record-properties.ts` with:
  - `assertTargetsAllowed(prop, ids, ctx)`: each id must exist, be active, be readable by the caller, and match `conditions`. The check uses `matchingIdsSql` (records.ts:372) with `compileFilterGroups` (search.ts:432). Otherwise it returns a 400 naming the ids that fail.
  - `validateConditions(prop)`: filter groups must compile against the target object; this runs on property create or update.
- Enforce conditions on association routes too: PUT `/v1/objects/:object/:id/associations/...` (`routes/records.ts:467`) and `createRecord` `associations` with a property-owned `label_id` run `assertTargetsAllowed`. Writing through the association card with that label is still allowed but checked.
- Changing `conditions` later does not remove existing values. They stay until edited, and the UI shows a "no longer matches" hint (cheap: compare with the picker result).
- `routes/schema.ts` `propertyOut` (38): include `target_object`, `single_value`, `conditions`, `label_id`. The label list (`schema.ts:383`) marks property-owned labels (`property: api_name`).
- `api/src/search.ts`: map `record` in `valueType` (146) to the array path. Allow `eq`/`in`/`contains`/`has_property`/`not_has_property` and refuse sorting (as with multi-value).
- `routes/records.ts:203` clone: copy record property values through the diverted write.
- `api/src/openapi.ts`: `propertySchema` and the PropertyCreate enum.

### Web
- `web/src/lib/api.ts:138` Property type: add `record` and its options.
- `web/src/pages/PropertySettings.tsx`: add `record` to `NEW_TYPES`/`TYPE_LABELS`. The options UI has:
  - a target object Select (locked after create)
  - a single value switch
  - an inverse label
  - a conditions editor reusing `components/FilterBuilder.tsx` against the target object's schema
- New `web/src/components/RecordPropertyField.tsx`: a menu-style picker built on `Select` with `onSearch`, calling `/v1/objects/:target/search` with `filter_groups: conditions` (the endpoint already accepts them). Single mode uses one Select; multi mode uses chips plus an add picker. Values link to the record page.
- Use it in:
  - `RecordPage.tsx` `PropertyList` (branch like `FileField` at 1527)
  - `CreateRecordPanel.tsx` (323)
  - the `ObjectTable.tsx` inline cell editor (1863+)
  - `ui.tsx` `isEditable`/`PropertyInput`
- Display: `lib/display.tsx` formats ids as record names. Tables already fetch associations; add record properties to the `associations` request so names are available, or resolve names by a batched search. Pick whichever matches how `AssociationCell` gets names.
- Filters: `lib/filters.ts` `fieldsFromSchema` maps `record` to a record-picker value input with the operators is any of, is none of, is known and is unknown.
- Hide property-owned labels from association card label menus (`RecordPage.tsx` `labelChoices` 3730). The row text keeps the label so the inverse side shows "Referred by" etc. Settings > Association labels lists them as read-only, "Managed by property X".
- Changes tab (`RecordPage.tsx` 3217+): association history rows whose label is owned by a property show as a change to that property.
- `MergeRecordsModal.tsx`: show record properties read-only (associations merge automatically).

### Forms
- `api/src/forms.ts` `formProperty` (119) and `FormBuilder.tsx:111`: allow `record`, rendered as a `select`/`multiselect` field whose options are the matching target records, resolved server-side when the form definition is served. This is capped (e.g. 200 options); bigger sets are refused in the builder with a message. The public payload carries ids and names only. On submit, ids go through `assertTargetsAllowed` with conditions applied, and access is limited to what the form exposes.
- Public renderer: no change (it switches on the field type).

### Automations
- They run through the REST API, so writes and checks come for free.
- `engine.ts` events (293-307): association history rows with a property-owned label also raise `updated` / `property_changed` for that property name. `model.ts:178` accepts `record` property names.
- Update `api/src/automations/guide.ts` with how to set a record property (`{prop: "id"}` or `["id", ...]`).

### MCP
- `api/src/mcp.ts`:
  - `create_property` enum (1499) adds `record` with its options.
  - `describe_object` shows `target_object`, `single_value` and `conditions`.
  - `update_record`/`create_record` accept ids (shared write path).
- `api/src/views-guide.ts` `PROPERTIES` (471) and `columnType` (564), and `display/cards.ts` value rendering (show names).

### Out of v1
Imports and exports beyond the raw id (imports will accept ids only, with conditions enforced through the shared write path; matching by name later), calculations reading a record property, document template merge fields by property, and dynamic conditions.

### Docs and handoff
- `docs/property-types.md`: a `record` section.
- `docs/architecture.md`: in Associations, describe property-owned labels and the cache column.
- `HANDOFF.md` entry.

## Verification
- SQL test `db/tests/048_record_properties.sql`:
  - create a property, confirm the label exists
  - associate and dissociate, confirm the cache column
  - check the single-value limit
  - archive and delete the property
  - merge two records holding values
  - confirm that direct edits to the owned label are refused
- API tests `api/src/record-properties.test.ts`: condition compile and refuse, and the write diff (add/remove/replace). Extend `search.test.ts` for the `record` filter.
- Full checks from AGENTS.md: API typecheck, `cd api && npm test`, `cd web && npm run build`, `./db/test-local.sh`.
- End to end against a local stack:
  - create "Vendor" (company to company, single, condition Type is Vendor)
  - pick it on the record page and in a table cell
  - confirm a non-vendor id is refused by the API and MCP
  - filter the table by it
  - see the inverse on the vendor's association card
  - use it on a ticket form
  - confirm a `property_changed` automation fires
