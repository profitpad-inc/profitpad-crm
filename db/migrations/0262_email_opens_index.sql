-- "Who opened an email lately" read every email: no index knew when an email
-- was first opened. Only the opened ones are in it, about a third.
-- Checked by db/tests/103_email_opens_index.sql.
-- pcrm:online concurrently

create index concurrently if not exists pci_native_emails_first_opened_at on crm.pc_0031 (first_opened_at) where first_opened_at is not null;
