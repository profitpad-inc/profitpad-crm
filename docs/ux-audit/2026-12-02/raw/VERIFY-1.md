# VERIFY-1, Verifier 1 results (2026-12-02)

Viewport 1440x900, https://crm.profitpad.com, seed data. Records created with tag VER-1 and moved to the recycle bin at the end.

Note on tabs: I first worked in a tab named "seed" that the pane opened on navigate. Partway through, that tab showed /objects/automations, a page I never opened, so it was probably shared with another tester. From item 5 on I used my own tab (tab-4). The results for items 1 to 4, 6, 9 and 10 come from the "seed" tab before that happened, and each was read straight after my own action.

## 1. Inline date edit, CONFIRMED (and one part is worse than reported)

What I did: created deal "VER-1 Deal". In the record page's left panel I clicked Close date (a text input with placeholder "YYYY-MM-DD" and a calendar), typed each value and pressed Enter.

What I saw:
- `12/31/2026` saved as "Jan 1, 2026". A "Saved" toast appeared and there was no error.
- `2026-13-45` saved as "Feb 14, 2027". A "Saved" toast appeared and there was no error.
- `next friday`: the field held "Feb 14, 2027" before the edit. After Enter it showed "--" and a "Saved" toast appeared. So the text is not just ignored: the existing date is cleared, and nothing warns you.

## 2. Quote totals, part 1 CONFIRMED, part 2 CHANGED

What I did: from the deal I created quote "VER-1 Quote". I added one custom line, "VER-1 Line", qty 1, unit price 3,444.25, and saved it, so Amount became $3,444.25. Then I set Discount type to "Percent", typed 10 into Discount value and pressed Enter.

What I saw:
- The "Update amounts?" dialog said: "Update the quote amount to match its line items less its discount? Quote VER-1 Quote: $3,444.25 → $3,099.82".
- Part 1: I pressed Cancel, then Refresh. The preview showed "Subtotal $3,444.25", "Discount (10%) -$344.43", and "Total $3,444.25". The record's Amount stayed $3,444.25. So the discount row shows but the total is undiscounted, as reported.
- Part 2: to bring the dialog back I changed the value to 11 (Cancel), then back to 10, and pressed Update. After Refresh the preview showed "Discount (10%) -$344.43" and "Total $3,099.82", and Amount read $3,099.82. The printed discount is $344.43, not $344.42, and $3,444.25 minus $344.43 is exactly $3,099.82. On screen the rows add up. The only debatable point is rounding: 90% of 3,444.25 is 3,099.825, which would round to 3,099.83 if the total were rounded directly. The claimed mismatch (344.42 against 3,099.82) did not appear.
- I did not press Publish.

## 3. Create invoice with only a name, CONFIRMED

What I did: on Invoices I opened Create invoice (fields: Name, Due date), typed "VER-1 Invoice" and pressed Create.

What I saw: the new record shows "Invoice number --", Status Draft. All 20 seed invoices have numbers, including the drafts: "Invoice 1005 INV-FC98-0005 Draft", "Invoice 1010 INV-FC98-0010 Draft" and the rest run INV-FC98-0000 to INV-FC98-0019. I did not publish it.

## 4. Create panels accept an empty form, CONFIRMED

What I did: opened the Create panel on Deals, Companies and Products, and read each footer button's `disabled` state with nothing typed.

What I saw:
- Deals: "Create" enabled (disabled=false).
- Companies: "Create" enabled. I pressed it once with the form empty. That made a company titled "#0000030d76", with no error and every field "--" except Owner, which defaults to Chris Becher. I moved it to the recycle bin.
- Products: "Create" enabled.
- Also seen: Invoices' Create is enabled when empty too. For comparison, Contacts' create button stays disabled until something is typed and is labelled "Give a name, an email or a phone."

## 5. Email composer template, CONFIRMED

What I did: on contact "VER-1 Verify" (ver1@example.test) I pressed Email, then Template, and picked "Welcome".

What I saw:
- The Subject became `Welcome aboard, {{ contact.first_name | default: "friend" }}`.
- The body became `Hi {{ contact.first_name | default: "there" }},` then "Thanks for getting in touch. ..." then "Talk soon," then `{{ owner.first_name | default: "The team" }}`. Below that, the signature block still reads "Cheers, / Chris" with the ProfitPad logo. So the tags are raw (not filled with "VER-1"), and there are two sign-offs ("Talk soon, ..." and "Cheers, Chris").
- I pressed Cancel, which asked "Discard this email?", and I pressed Discard. I never pressed Send or Send later.

## 6. Settings > Snippets at 1440 wide, CONFIRMED

What I did: opened /settings/snippets and measured with JavaScript.

What I saw: the table is 1247px wide (scrollWidth 1247) inside a wrapper `.access-table` with clientWidth 1062 and overflow-x auto, whose right edge is at x=1400. The only snippet row ("Test snippet", #test) has "Edit" at x 1471 to 1511 and "Delete" at x 1515 to 1570. Both sit past the 1440 viewport and past the wrapper, so you have to scroll sideways to reach them. On screen the "Created" column is cut off at the right edge.

## 7. Form preview submit with a required answer missing, COULD NOT REPRODUCE

What I did: opened seed form "default contact form" (/objects/forms/0000000001) and pressed Preview. I typed `ver1-preview@example.test` in the email field, "VER-1" in First name and "VER-1 preview answer" in the details box. I left Last name (required) empty and pressed Submit.

What I saw: Last name got a red outline and the text "Last name is required." Every typed answer stayed: email, first name and details all kept their values, which I checked with JavaScript after Submit. Nothing was submitted, and Form submissions stayed at 4.

## 8. Seed form "Contact us", CONFIRMED

What I did: opened /objects/forms/0000000007.

What I saw: the header reads "Live · 3 fields". Fields 1, 2 and 3 show as blank rows with no name. Opening field 1 shows Label empty and Type "undefined", with "Shown on the form: Yes, ask it". In the right column, the "Public form" card has a green "Live" badge, and its body says "No key yet. Publish, or make one to host or embed this form." The left panel shows Status "Published".

## 9. Record page tab strip at 1440, CONFIRMED

What I did: on contact "VER-1 Verify" I measured the `.tabs` element.

What I saw: scrollWidth 707 against clientWidth 660, overflow-x auto. The strip spans x 432 to 1092. The tab right edges are Activity 483, Calls 536, Emails 599, Notes 659, Tasks 718, Form submissions 859, Page views 955, Automations 1060 and Changes 1139. "Changes" sits past the strip's right edge, so it is clipped. There is no mask-image, and the strip and its parent have no ::before or ::after content, so there is no fade or arrow.

## 10. Record center column with the create side panel open, CHANGED (narrow, but not one letter per line)

What I did: on deal "VER-1 Deal" I pressed + on the Quotes card, then "Create quote", which opened the side panel.

What I saw: `.record-middle` measured 264px wide, and the activity tab strip inside it 208px (on the contact page without the panel the strip was 660px). The tabs were cut to "Activity Calls Emails No…", the search box and "Any time" wrapped onto separate rows, and "This deal was created by Chris Becher in the CRM." wrapped to about four words per line. That is cramped, but not one letter per line.

## Extra

- None beyond the note in item 1 (the "next friday" entry wipes an existing date).

## Cleanup

Moved to the recycle bin: contact "VER-1 Verify" (00000f637f), deal "VER-1 Deal" (0000049435), quote "VER-1 Quote" (0000000021), invoice "VER-1 Invoice" (000000002a), and the blank company "#0000030d76". The custom line item "VER-1 Line" belonged to the quote. It did not appear among the rows I could see on the Line items table, but I could not search for it without filtering (not allowed), so it may still exist in the Line items table.
