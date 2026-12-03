# Credit applications (idea for later)

Status: not started. Written 2026-12-02 from a conversation about adding a formal credit application process to the CRM. Nothing here is built.

## The short answer

A business (B2B) credit application, where a customer gets terms such as net 30 instead of paying up front, does not require any automatic check with a bank. The checking is mostly a process staff run themselves. Automated checks (credit bureaus) are optional add-ons.

## What a credit application usually involves

1. **The application form.** The customer fills in:
   - Legal business name, operating name, address, business number or tax ID, type of business, years in business
   - Owners or principals
   - Requested credit limit and expected monthly purchases
   - Trade references: usually 2 or 3 suppliers that already give them credit
   - Bank reference: their bank name, branch and account contact
   - Optionally, financial statements, mainly for a large limit
2. **Terms and consent.** They accept the credit terms (payment terms, late interest, collection costs) and sign. The signature usually also authorizes contacting their references and bank and pulling a credit report. A personal guarantee from an owner is sometimes included.
3. **Verification.**
   - Staff call or email the trade references: how long they have had an account, their limit, whether they pay on time
   - A bank reference request goes to the bank: it confirms the account exists, roughly how long it has been open, and sometimes a general balance range. The bank only answers because the customer signed the authorization. This is a form or letter, not an integration.
   - Optionally, a business credit report from a bureau (Dun & Bradstreet, Equifax, Experian). It costs money, needs an account with the bureau, and can be pulled by hand on their website or through their API.
4. **Decision.** Approve, decline, or approve a lower limit. Record the limit, payment terms and review date.
5. **Ongoing.** Watch the balance against the limit, put accounts on hold when they go over or pay late, and review limits now and then.

## What the CRM already has (checked 2026-12-02 against FEATURES.md and the code)

- Custom objects with typed properties, which could hold a "Credit application" record associated with the company
- Forms (hosted or embedded, with conditions) to collect the application. No file upload support was found in `api/src/forms.ts`, so attaching financial statements may not work today (not confirmed either way)
- E-signature with signing fields, but only on quotes
- Document templates (Liquid HTML to PDF), for the signed application PDF or a bank reference request letter
- Automations, to email reference requests, create review tasks and update the limit on approval
- Invoices and Stripe payments, which a limit check could tie into
- Strict mode with fields hidden until revealed, relevant because applications hold sensitive data (bank details, guarantor information)

## What would need to be added

1. **Credit application object**: status (draft, submitted, checking references, approved, declined), requested and approved limit, terms, reviewer, decision date, notes
2. **Credit fields on companies**: credit limit, payment terms, credit status (active, on hold), next review date
3. **E-signature outside quotes**: built 2026-12-02 as document signing (`docs/signing.md`): a signing flow with the application form, staff review, the terms as a document template, several signers (a guarantor can be a second outside signer) and the signed PDF saved on the company. Not released yet.
4. **File upload on forms**, if financial statements should be attached
5. **Reference checks**: one task per reference for staff to fill in, or an automation that emails each reference a short form and saves the answers back to the application
6. **Approval step**: only certain roles can approve, with limits above a set amount going to someone more senior
7. **Enforcement**, the part that makes it more than paperwork: warn or block a new quote or invoice when it would push the customer over their limit or they have overdue invoices
8. **Optional bureau integration**: a connection that pulls a credit report or score and saves it on the application. Needs a contract with the bureau; their current API terms and prices are not known.

A realistic first version is items 1, 2, 5, 6 and 7 on what exists now, plus the signing change in item 3. Items 4 and 8 can wait.

## Cautions (not verified, check before building)

- **Personal guarantees:** checking an individual guarantor's personal credit falls under consumer credit reporting laws, which have their own consent and disclosure rules, separate from a business credit check. Have a lawyer review the consent wording for each place the CRM is used.
- **Bank details:** storing account numbers raises the security bar. Storing only the bank name and contact may be enough.
