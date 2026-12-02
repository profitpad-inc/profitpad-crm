# UXT-05 Quote to cash, final report

Desktop 1440 by 900, light scheme, signed in as the seed user. Everything below was seen on screen. I did not accept, sign, decline, pay, or send anything. Note for the coordinator: the brief required opening the public pages, which needs the "Publish" button on the quote and invoice. Pressing it showed the toasts "Quote sent" and "Invoice opened" and changed the statuses to Sent and Open. The Activity tab on the quote showed only the "Created" entry afterwards (no email entry), and the contact address was `uxt05.quinn@example.test`. I could not confirm from the screen whether any email is sent on publish, so that is flagged as unverified.

## 1. Scores

| Page or flow | 1 Orientation | 3 Plain language | 4 Visual hierarchy | 6 Feedback | 9 Craft | Reason |
|---|---|---|---|---|---|---|
| Products table and create panel | 3 | 3 | 4 | 2 | 4 | Clean table, but an unexplained filter chip was pre-applied and an empty form creates a nameless product |
| Product record page | 3 | 3 | 4 | 4 | 4 | Inline edit and "Saved" toast are good; Call and Email actions on a product make no sense; no line items shown |
| Create quote panel | 3 | 4 | 4 | 3 | 4 | Short and calm, but no customer, currency or line items at creation |
| Quote record page (the quote editor) | 3 | 2 | 3 | 3 | 4 | Live preview is excellent; signing fields are raw JSON; line items are buried at the bottom of the right column; 20 properties in one flat list |
| Line items editor (modal) | 4 | 3 | 4 | 4 | 4 | Fast and keyboard friendly; no tax, no per-line discount; mixed number formats |
| Document template page | 2 | 1 | 3 | 3 | 3 | A developer tool (Liquid source) presented to every user; two tabs both called "Preview" |
| Public quote page | 2 | 3 | 4 | n/a | 3 | Tidy document, but no seller identity at all, and totals that can fail to add up |
| Create invoice panel and invoice record page | 3 | 3 | 3 | 2 | 3 | No preview, no template, no PDF, no invoice number, bad date silently dropped |
| Public invoice page | 2 | 3 | 3 | n/a | 3 | Bare: no seller, number, dates, payment instructions or actions |
| Delete (Archive) flow | 3 | 2 | 4 | 2 | 4 | Good confirm modal, but the menu says "Archive", the modal says "recycle bin", and there is no success toast or Undo |

## 2. Measurements

- Clicks per task (taken versus my estimate of shortest possible):
  - Create product with name and price: 1 click plus typing is possible in the panel. I took 3 (Create on the empty form, then two inline edits) because the empty form was accepted.
  - Create quote with 3 lines and a contact: 12 clicks (Create quote, Create, scroll, + on Line items, pick product twice, Custom line, Add line, Save, + on Contacts, Associate an existing contact, pick). A combined create form could do it in about 6.
  - Get a customer link: 1 click (Publish). Good.
  - Create invoice with one line and a contact, published: 8 clicks.
- Navigation timing (`performance.getEntriesByType('navigation')[0]`):
  - Quote record page: responseStart 12 ms, domContentLoaded 29 ms, load 30 ms
  - Public quote page: responseStart 9 ms, domContentLoaded 50 ms, load 50 ms
  - Public invoice page: responseStart 14 ms, domContentLoaded 37 ms
  - In-app content settled within my 1 to 2 second waits every time; I did not time it more finely.
- Console errors: 94 error entries by the time I had viewed the quote page and the template page, all the same text: "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set." They come from the preview frame. No other errors seen.
- Failed network requests on the public quote page (resource entries with status 400 or above): 0.
- Horizontal overflow at 1440: false on the quote record page, public quote page and public invoice page.
- Native `select` elements on the quote record page: 0.
- Contrast on the public quote page (inside the document frame, on white): body text rgb(11,18,32) 18.72; muted labels rgb(71,84,103) 7.69; "Accept quote" white on rgb(29,78,216) 6.7; "Download PDF" link 6.7. Public invoice page: same two colors, 18.72 and 7.69. All pass.
- Smallest text on the public quote: 11.33px ("Attention", "Valid until", the status pill).
- Public quote buttons: 43px tall (Accept quote 139 by 43, Decline 96 by 43, Download PDF 132 by 43), one pixel under the 44px target.
- Money arithmetic checked by hand: Subtotal CA$3,444.25, Discount (10%) -CA$344.42, Total CA$3,099.82. 3,444.25 minus 344.42 is 3,099.83.

## 3. Findings

### Customer-facing totals can fail to add up after cancelling "Update amounts?"
- Where: https://crm.profitpad.com/objects/quotes/0000000020 and its public page /p/quote/#...
- Steps: 1. Create a quote and add line items totalling $3,444.25. 2. Set Discount type to "Percent". 3. Set Discount value to 10 and press Enter. 4. In the "Update amounts?" dialog press Cancel. 5. Press Refresh on the preview, or publish and open the customer link.
- Saw: The preview and the live public page show "Subtotal CA$3,444.25", "Discount (10%) -CA$344.42", "Total CA$3,444.25". The discount line is printed but not applied. I reproduced the dialog a second time with 15 ("CA$3,444.25 → CA$2,927.61") and cancelling again left the old total with the new discount line.
- Expected: A document that goes to a customer can never show a discount that is not reflected in the total.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Either always recompute the total from lines and discount (no dialog), or, if the amount is deliberately overridden, hide the Subtotal and Discount rows and show a visible "Amount overridden" warning on the record with a "Recalculate" button.
- Effort: M
- Confidence: saw it myself twice

### "Publish" reports "Quote sent" and flips the status with no confirmation and no way back
- Where: https://crm.profitpad.com/objects/quotes/0000000020 (same on invoices: /objects/invoices/0000000029)
- Steps: 1. Open a draft quote. 2. In the Customer link card press "Publish".
- Saw: Instantly, with no confirmation, a toast "Quote sent", Status changes from "Draft" to "Sent", badge changes to "Live". On the invoice the toast is "Invoice opened" and Status becomes "Open". The card then offers only "New link" and "PDF" (quote) or "New link" (invoice). I saw no Unpublish, Withdraw or Back to draft. The Activity tab still shows only "Created".
- Expected: The button label, the toast and the status should use one verb. "Sent" makes a rep think an email went to the customer. "Invoice opened" reads as if the customer opened it. A step that exposes a document to a customer should be reversible and should appear in the activity stream.
- Metric: 3 Plain language
- Severity: major
- Fix: Toasts "Quote published. Copy the link to share it." and "Invoice published". Rename the status "Sent" to "Published" or "Open" (the public page already calls it "Open"). Add "Unpublish". Log "Published by Chris Becher" in Activity.
- Effort: M
- Confidence: saw it myself twice (once on the quote, once on the invoice)

### Signing fields are edited as raw JSON
- Where: https://crm.profitpad.com/objects/quotes/0000000020, Signing card
- Steps: 1. Open any quote. 2. Look at the Signing card. 3. Type "PO number" in the box and press "Save fields".
- Saw: Label "Fields the customer fills in before signing (JSON)", a code box with placeholder `[ { "key": "po_number", "label": "PO number", "type": "text", "required": true } ]`, helper "Each field: key (a-z, 0-9, _), label, type (text, email or date), required (true or false). The link can prefill a field with ?key=value." After saving plain text: a red box "signing_fields must be valid JSON".
- Expected: A sales rep adds a signing field with an "Add field" button, a label box, a type menu and a Required switch.
- Metric: 3 Plain language
- Severity: major
- Fix: Replace the box with a small repeating row editor (Label, Type menu, Required switch, remove). Generate the key from the label. Keep JSON behind an "Advanced" disclosure. Reword the error to "That is not a valid field list. Check the brackets and quotes."
- Effort: M
- Confidence: saw it once

### Public quote and invoice pages never say who they are from
- Where: /p/quote/#... and /p/invoice/#... (customer view)
- Steps: 1. Publish a quote with a contact and lines. 2. Open the customer link.
- Saw: Quote: title "UXT-05 Quote for Quinn", "Attention UXT-05 Quinn Buyer", "Valid until January 1, 2027", the lines and total, then a second card repeating the title with "Open", "Accept quote", "Decline", "Download PDF". Invoice: title, "Open", "Attention", one line, "Total $3,703.50". Neither page shows a seller name, logo, address, contact person, quote or invoice number, or issue date. The invoice also shows no due date, no payment instructions and no button of any kind.
- Expected: A customer asked to accept or pay needs to see who is asking, a reference number, the dates, and what to do next.
- Metric: 1 Orientation
- Severity: major
- Fix: Add a header block to the standard templates with workspace logo, legal name, address, the owner's name and email, document number, issue date. On the invoice add due date, amount due, "How to pay", and "Download PDF".
- Effort: M
- Confidence: saw it once on each page

### An invoice can be published with no invoice number and no due date
- Where: https://crm.profitpad.com/objects/invoices/0000000029
- Steps: 1. Invoices > Create invoice. 2. Type a name only. 3. Create. 4. Add a line item. 5. Press Publish.
- Saw: Status "Open", "Invoice number --", "Due date --", "Currency --". Seed invoices carry numbers such as "INV-FC98-0000", so numbering is expected but is not automatic.
- Expected: The number is assigned automatically, and publishing is blocked or warned until a due date and currency exist.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Auto-number on create. Default due date (for example 30 days). Before publish, show a checklist of what is missing.
- Effort: M
- Confidence: saw it once

### An unreadable date is silently thrown away
- Where: https://crm.profitpad.com/objects/invoices, Create invoice panel
- Steps: 1. Create invoice. 2. Type a name. 3. In Due date (placeholder "YYYY-MM-DD") type "next friday". 4. Press Create.
- Saw: The invoice was created with "Due date --". No error, no hint.
- Expected: Either understand the phrase or keep the panel open with "Enter a date like 2026-12-11".
- Metric: 7 Forgiveness
- Severity: major
- Fix: Validate on blur and on submit, mark the field, and do not create until it is fixed or cleared.
- Effort: S
- Confidence: saw it once

### A completely empty product can be created
- Where: https://crm.profitpad.com/objects/products
- Steps: 1. Create product. 2. Press Create without typing anything.
- Saw: A product was created and opened, titled "#000000002b", every property "--". In the contact panel the Create button is greyed out with the hint "Give a name, an email or a phone."; the product, quote and invoice panels have no such rule.
- Expected: Name is required for a product, and the Create button behaves the same in every create panel.
- Metric: 5 Consistency
- Severity: major
- Fix: Require Name on products, quotes and invoices, with the same disabled Create button and hint the contact panel uses.
- Effort: S
- Confidence: saw it once

### One-cent mismatch between the discount line and the total
- Where: https://crm.profitpad.com/objects/quotes/0000000020 preview
- Steps: 1. Lines totalling 3,444.25. 2. Discount type Percent, value 10. 3. Press Update in "Update amounts?". 4. Refresh the preview.
- Saw: "Subtotal CA$3,444.25", "Discount (10%) -CA$344.42", "Total CA$3,099.82". By hand, 3,444.25 minus 344.42 is 3,099.83.
- Expected: The printed rows add up exactly.
- Metric: 9 Craft
- Severity: minor
- Fix: Round the discount amount to cents first, then compute total as subtotal minus the rounded discount.
- Effort: S
- Confidence: saw it once

### "Live" badge next to "No link yet"
- Where: https://crm.profitpad.com/objects/quotes/0000000011 (seed, Accepted) and https://crm.profitpad.com/objects/invoices/0000000015 (seed, Paid)
- Steps: 1. Open either record. 2. Read the Customer link card.
- Saw: Green badge "Live", and underneath "No link yet. Publish, or make one to share this quote with the customer." with a "Make link" button.
- Expected: One state. If there is no link, the customer cannot see it, so it is not live.
- Metric: 3 Plain language
- Severity: minor
- Fix: Show "Live" only when a link exists; otherwise show "No link" in neutral grey.
- Effort: S
- Confidence: saw it myself twice

### The amount keeps a plain "$" after the currency is set to CAD
- Where: https://crm.profitpad.com/objects/quotes/0000000020
- Steps: 1. Set Currency to CAD on a quote with an amount.
- Saw: Left column: "Amount $3,444.25", "Currency CAD", "Amount in base currency $2,417.87". The preview and public page show "CA$3,444.25". Two different "$" amounts sit an inch apart with nothing to tell them apart. Changing the currency also relabelled the same number from dollars to Canadian dollars with no question asked.
- Expected: Money shown in a non-base currency carries its code or symbol everywhere, and a currency change on a priced document asks whether to convert or relabel.
- Metric: 3 Plain language
- Severity: minor
- Fix: Format Amount with the record's currency ("CA$3,444.25") and the base amount with its code ("US$2,417.87").
- Effort: S
- Confidence: saw it once

### A quote with no currency still prints "$", and an empty one prints "n/a"
- Where: https://crm.profitpad.com/objects/quotes/0000000020 and the public invoice page
- Steps: 1. Create a quote. 2. Look at the preview before adding lines. 3. Add lines without setting Currency.
- Saw: Empty quote preview: "Total n/a" in the largest type on the page. With lines and "Currency --": "$3,444.25". The public invoice (Currency "--") showed "$3,703.50".
- Expected: New quotes and invoices start in the workspace's base currency, and an empty total reads "$0.00" or an "Add line items" prompt.
- Metric: 9 Craft
- Severity: minor
- Fix: Default Currency on create. Replace "n/a" with an empty state in the preview.
- Effort: S
- Confidence: saw it once

### Line items are the heart of a quote but live at the bottom of the side column
- Where: https://crm.profitpad.com/objects/quotes/0000000020
- Steps: 1. Create a quote. 2. Look for where to add products.
- Saw: The right column shows Customer link, Template, Signing, Contacts, Companies, Deals, Tickets, and only then "Line items", below the fold at 900px. I had to scroll the right column to find it. The create panel offers only Name, Expiration date and Template.
- Expected: Adding lines is the first thing offered on a new quote.
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Put an "Add line items" button in the empty preview, and move the Line items card to the top of the right column. Move Signing and Template lower.
- Effort: S
- Confidence: saw it once

### No taxes anywhere, and no per-line discount in the editor
- Where: Line items modal on quotes and invoices; public pages
- Steps: 1. Open the Line items editor. 2. Look for tax or discount.
- Saw: Columns "#", "Product", "Description", "Qty", "Unit price", "Unit cost", "Ext.". No tax column, no tax row in the totals, no tax property on the quote or invoice. The Line items table (/objects/lines) and the public invoice both have a "Discount" column, which the editor cannot fill; on the public invoice it printed as an empty column.
- Expected: Tax rate per line or per document, shown as its own row; a discount column in the editor, or no empty Discount column on the customer's invoice.
- Metric: 2 Findability
- Severity: minor (major for any business that must show tax)
- Fix: Add a tax rate setting and a "Tax" row; hide the invoice Discount column when no line has one.
- Effort: L
- Confidence: saw it once

### Negative quantity and silent rounding in the line editor
- Where: Line items modal, https://crm.profitpad.com/objects/quotes/0000000020
- Steps: 1. Add a product line. 2. Type -2 in Qty. 3. Add a custom line with Unit price 99.999.
- Saw: The line showed "-$258.00" and "Cost -$110.00" with no warning. The custom line showed "$100.00"; the third decimal was rounded without a word.
- Expected: A negative quantity asks "Is this a credit?" or is refused; price inputs limit to two decimals as you type.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Minimum 0 on Qty unless a "Credit line" option is chosen; restrict decimals to the currency's precision.
- Effort: S
- Confidence: saw it once

### Mixed number formats inside the line editor
- Where: Line items modal
- Steps: 1. Add one product line and one custom line.
- Saw: Product lines show Unit price as bare editable numbers "1234.5" and "129"; the custom line shows "$100.00" as plain text that cannot be edited in place; "Ext." shows "$3,086.25". The Product column shows a grey chip with the raw record id "000000002b" when the product has no SKU. In the record's left column Discount value reads "10", not "10%".
- Expected: One money format in one grid; a product without a SKU shows its name; a percent shows "%".
- Metric: 5 Consistency
- Severity: minor
- Fix: Format price inputs on blur ("1,234.50"), make custom lines editable inline, fall back to the product name in the chip, suffix the discount with "%" or the currency.
- Effort: S
- Confidence: saw it once

### The document template page is a code editor
- Where: https://crm.profitpad.com/objects/document_templates/0000000001
- Steps: 1. On a quote, press "Open Standard quote".
- Saw: "Template HTML (Liquid) · Published · Default for every record without its own template", a banner "We recommend building and changing document templates by asking your AI through the CRM's MCP connection. What's that?", a "Draft code" property showing `{%- comment -%}`, and an HTML tab of Liquid source. The source comment reads "Installed by migration 0080 as the default quote template". The page has a top tab "Preview" and an inner tab "Preview". "Data sources" says "No data sources. Press Edit to write it."
- Expected: A non-developer can at least set logo, company details, footer text and accent color without code.
- Metric: 3 Plain language
- Severity: minor
- Fix: Add a small "Branding" form above the code (logo, address, footer, terms). Rename the inner tab to "Rendered". Remove the migration remark from the visible source. Hide "Draft code" and "Draft queries" from the property list.
- Effort: L
- Confidence: saw it once

### Invoice has no preview, template or PDF, unlike the quote
- Where: https://crm.profitpad.com/objects/invoices/0000000029 versus https://crm.profitpad.com/objects/quotes/0000000020
- Steps: 1. Open a quote, then an invoice.
- Saw: Quote tabs "Preview, Activity, Automations, Changes", with Template and Signing cards and a "PDF" link after publishing. Invoice tabs "Activity, Form submissions, Automations, Changes", no Preview, no Template card, no PDF. The public quote is a document in a frame plus an action card; the public invoice is a single narrower card with a different layout.
- Expected: The two money documents are built the same way.
- Metric: 5 Consistency
- Severity: minor
- Fix: Give invoices the same Preview tab, Template card and PDF link. Drop "Form submissions" from invoices.
- Effort: M
- Confidence: saw it once

### Quotes and invoices do not appear on the contact, and nothing turns a quote into an invoice
- Where: https://crm.profitpad.com/objects/contacts/00000f6365; quote record actions menu
- Steps: 1. Associate a contact with a quote and an invoice. 2. Open the contact. 3. Open the quote's three-dot menu.
- Saw: The contact's right column showed only "Companies", "Deals", "Tickets". The quote's menu held "Merge", "Clone", "Archive". The invoice page had no Quotes card.
- Expected: A rep on a contact sees their quotes and invoices, and an accepted quote offers "Create invoice".
- Metric: 2 Findability
- Severity: minor
- Fix: Add Quotes and Invoices cards to contact, company and deal pages; add "Create invoice from this quote".
- Effort: M
- Confidence: saw it once

### Editing a live quote gives no warning
- Where: https://crm.profitpad.com/objects/quotes/0000000020 (Status "Sent", badge "Live")
- Steps: 1. Publish a quote. 2. Change Discount value and press Update.
- Saw: The amount changed from CA$3,444.25 to CA$3,099.82 with the same dialog as on a draft. Nothing mentioned that the customer's page is live. (Seed Accepted quotes do show lock icons on Expiration date, Amount and Currency, which is good.)
- Expected: "This quote is live. The customer will see the new total." before saving.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Add that line to the dialog when the badge is Live.
- Effort: S
- Confidence: saw it once

### "Archive" in the menu, "recycle bin" in the dialog, and no success message
- Where: any record's three-dot menu (invoice, quote, contact, product)
- Steps: 1. Open Record actions. 2. Choose "Archive". 3. Confirm.
- Saw: Menu item "Archive" (red). Dialog "Move this record to the recycle bin?" "You can restore it from the recycle bin later." with "Move to recycle bin". After confirming, the app jumped to the table with no toast and no Undo. Deleting a Live invoice gave no extra warning; its public link then read "This invoice link is not valid or has been withdrawn."
- Expected: One term, a toast "Moved to recycle bin. Undo", and a note when the record has a live customer link.
- Metric: 3 Plain language
- Severity: minor
- Fix: Rename the menu item "Move to recycle bin"; add the toast with Undo; add "Its customer link will stop working." when Live.
- Effort: S
- Confidence: saw it myself twice (four deletions)

### The breadcrumb is a "where I came from" trail, not a location
- Where: top bar on record and table pages
- Steps: 1. Delete a quote from its record page. 2. Look at the top bar on the Quotes table. 3. Separately, load a record URL directly.
- Saw: After deleting, the Quotes table showed "UXT-05 Quote for Quinn > Quotes" (the deleted record as the parent of the table). After creating a quote it read "Quotes > UXT-05 Quote for Quinn". On a direct load of a record URL there was no top trail at all.
- Expected: A stable trail that always reads Object > Record.
- Metric: 1 Orientation
- Severity: minor
- Fix: Build the breadcrumb from the page's place in the app, not from history.
- Effort: S
- Confidence: saw it myself twice

### Raw timestamps and system names in the Changes tab
- Where: https://crm.profitpad.com/objects/quotes/0000000020?tab=changes
- Steps: 1. Open a quote. 2. Open "Changes".
- Saw: "2026-12-02T01:32:19-05:00", "system:calculation" with a "Calculation" chip, "Created at Empty → 2026-12-02T06:30:33.379976+00:00", "Expiration date Empty → 2027-01-01", while the same page shows "Jan 1, 2027" and "1:30 AM" elsewhere.
- Expected: The same friendly dates as the rest of the app.
- Metric: 9 Craft
- Severity: minor
- Fix: Format with the app's date style; show "Automatic calculation" for the system actor.
- Effort: S
- Confidence: saw it once

### The preview does not refresh when a contact is associated
- Where: https://crm.profitpad.com/objects/quotes/0000000020
- Steps: 1. With the Preview tab open, associate a contact from the Contacts card.
- Saw: The preview stayed without the "Attention" block until I pressed "Refresh". Saving line items did refresh it by itself.
- Expected: Every change that affects the document refreshes it.
- Metric: 6 Feedback
- Severity: polish
- Fix: Refresh the preview on association changes and property saves.
- Effort: S
- Confidence: saw it once

### Table columns that leak inner workings or change meaning
- Where: https://crm.profitpad.com/objects/quotes and https://crm.profitpad.com/objects/products
- Steps: 1. Open either table.
- Saw: Quotes has a "Public key" column, "--" on every row. The "Line items" column shows "4 Line items" on some rows and a product name such as "Switch XL" on others. On Products, "Line items" is the first column, ahead of "Name", and the page opened with a "Filters 1" chip already applied (the URL gained `?filters=...has_property...__count...lines`) that I had not set. Money columns are left aligned.
- Expected: No internal columns by default; one format per column; Name first; money right aligned; no surprise filters.
- Metric: 4 Visual hierarchy
- Severity: polish
- Fix: Hide "Public key"; always show a count in "Line items"; right-align amounts. Check where the products filter came from (it may have been a saved state from another session, I could not tell).
- Effort: S
- Confidence: saw it once

### "None" appears twice in the Discount type menu
- Where: https://crm.profitpad.com/objects/quotes/0000000020, Discount type
- Steps: 1. Click Discount type.
- Saw: Options "None" (ticked), "None", "Percent", "Fixed amount".
- Expected: One "None".
- Metric: 9 Craft
- Severity: polish
- Fix: Drop the option named "None", or label the empty choice "Not set".
- Effort: S
- Confidence: saw it once

### Create-panel fields have no accessible names
- Where: https://crm.profitpad.com/objects/products, Create product panel
- Steps: 1. Open the panel. 2. Read the accessibility tree.
- Saw: Every text box is announced as textbox "--" (the placeholder). The visible labels "Name", "SKU", "Unit price" are not attached.
- Expected: Each input is named by its label.
- Metric: 11 Accessibility
- Severity: minor
- Fix: Associate each label with its input.
- Effort: S
- Confidence: saw it once

### Small copy and control details
- Where: quote create panel; public pages; products
- Steps: as described per item.
- Saw: (a) The date field shows "Jan 1, 2027" at rest and "2027-01-01" while editing. (b) "Ext." as a column header. (c) "Suggested name" as the label for a custom line's name, and "Customizations (one per line, e.g. 3" rear fill)". (d) The public quote repeats its title in the action card, and the "Open" pill means nothing to a customer. (e) Call and Email buttons on a product record. (f) Responder name, Responder email, Customer signed at and Customer IP show Edit buttons, so the signing evidence looks editable by hand (I did not try saving one). (g) The public "link not valid" page gives the customer nobody to contact.
- Expected: Plain, consistent wording and controls that fit the object.
- Metric: 3 Plain language
- Severity: polish
- Fix: (a) keep one date format, (b) "Line total", (c) "Name" and "Options", (d) remove the repeat and change "Open" to "Awaiting your response", (e) hide Call and Email on products, (f) make evidence fields read-only, (g) add the sender's contact details.
- Effort: S
- Confidence: saw it once each

## 4. Already great

- The live preview on the quote page, captioned "As the customer sees it, drawn by Standard quote", is the best thing in this area. Do not lose it.
- The line items editor: type to search, Enter picks, focus jumps to Qty, a fresh row appears, the total updates live, "Ins" and "Enter" and "Esc" key hints on buttons.
- "Discard your changes?" with "Keep editing" and "Discard" when pressing Escape on unsaved lines.
- Inline property editing with the "Saved" toast, plus per-property Edit, History and Copy buttons.
- "Update the quote amount from empty to $1,234.50" is a clear, honest switch.
- Locked Expiration date, Amount and Currency on accepted quotes.
- The empty search state on Line items: "No line items match "UXT-05"", "The search looks at name.", "Clear search".
- Public pages load in about 50 ms, have strong contrast, and no overflow.
- Typography of the standard quote (heavy title, double rule under the total) looks confident.
- Search text reaches the URL (`?s=`) on quotes, invoices and line items.

## 5. Big ideas

1. A real quote builder: one full-width page with customer, currency, validity, line items (with tax and discount) on the left and the live preview on the right, instead of a generic record page with the essentials scattered across side cards.
2. A branded document header set once in Settings (logo, legal name, address, tax number, footer terms), used by every quote, invoice and PDF, so no customer ever gets an anonymous document.
3. One clear lifecycle with one vocabulary: Draft, Published (link live), Viewed, Accepted or Declined, then "Create invoice", then Paid. Show it as a stepper at the top of the record, with Unpublish, and log each step in Activity.
4. Totals the system owns: subtotal, discount, tax and total always computed and always consistent; a manual override is a visible, deliberate exception with a badge.
5. A friendly signing-field editor and a publish checklist ("Customer, currency, due date, number, at least one line") that replaces silent gaps with a short list of what is missing.

## 6. Not covered

- Accept, Decline, signing and payment flows on the public pages: forbidden by the brief, so the signing form and payment step were not seen.
- The PDF itself ("PDF" on the quote, "Download PDF" on the public page): these are download links, and I did not download files. The template's "PDF" button was not pressed for the same reason.
- Whether "Publish" sends any email: nothing on screen showed one, but I cannot confirm it. Unverified.
- Online payment, Deposit type and Deposit value, Requires countersignature: seen as properties, not exercised.
- The custom "Page address" for the link and the "New link" button: not exercised.
- Payments, Orders and Carts objects: not opened beyond the Payments card on a seed invoice.
- Phone and tablet widths, and dark mode: left to UXT-11, UXT-12 and UXT-13.
- Editing the document template: looked only.
- I mis-clicked once: my first Publish click landed on empty space because the page layout had shifted after a reload. No effect.

## 7. Cleanup

Created, then moved to the recycle bin through Record actions > Archive (all four confirmed gone from their tables):
- Product "UXT-05 Consulting Hour" (/objects/products/000000002b)
- Contact "UXT-05 Quinn Buyer", uxt05.quinn@example.test (/objects/contacts/00000f6365)
- Quote "UXT-05 Quote for Quinn" (/objects/quotes/0000000020), which had been published
- Invoice "UXT-05 Invoice for Quinn" (/objects/invoices/0000000029), which had been published; its public link now reads "This invoice link is not valid or has been withdrawn."

The four line items I added (three on the quote, one on the invoice, one of them a custom line "UXT-05 Custom install") no longer appear in /objects/lines?s=UXT-05 ("0 records"). The records sit in the recycle bin; I did not empty it. I changed no settings, templates, themes or seed records. My tab (tab-6) is closed.
