# Defense: Receipt reader

## Why
Base44's Travel Ops read receipts so expenses did not have to be typed in (old item 4.6, receipt scanning). Built 2026-12-01.

## Triggers
No record, schedule or webhook trigger. It runs when called from Travel ops' expense panel (Read receipt) with runAutomation('defense-receipt-reader', input). callable.from_views is on for everyone; each run acts as the viewer.

## What it does
1. Reads the input: file (name, mime_type, base64) and categories (the expense Category choices, value and label).
2. No file: ok false, "Add a receipt photo or PDF first." A type other than JPEG, PNG, WebP, GIF or PDF: ok false, with a hint for HEIC photos.
3. Step "Ask Claude": the "anthropic" connection's fetch to the Messages API, claude-haiku-5-5, max 800 tokens, the photo as an image block or the PDF as a document block, asking for JSON only.
4. Dry run: ok false, "Dry run: Claude was not called." An HTTP or API error: ok false with Claude's message. Text that is not JSON: ok false, "Could not read the receipt". Claude says it is not a receipt: ok false, "Not a receipt: ...".
5. Returns ok true and receipt: amount (rounded to cents, or null), currency, expense_date (YYYY-MM-DD or empty), vendor, category (only one of the given values, else empty) and notes.

## Reads and writes
- Reads: nothing in the CRM; only the file the view sends (the view has already uploaded it to the expense's Receipt field).
- Writes: nothing. The view fills the expense form for the person to check and save.
- Scopes: connection:anthropic
- Connections and outside services: the "anthropic" connection (Settings > Connections), api.anthropic.com.

## Edge cases
- A receipt in another currency: currency says so; the view notes that amounts are in USD and leaves converting to the person.
- Large photos: the view shrinks photos to 1,600 pixels before sending; PDFs go as they are (the API's size limit applies).
- The cost of this call is not counted in the run's cost or the monthly AI cap (connection fetch, as for the BOM reader).
- No retries (retries 0).

## Change log
- 2026-12-01: built for Travel ops and added to the defense package (0.4.0).
