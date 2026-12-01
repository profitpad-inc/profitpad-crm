# Certificate of destruction (template)

A template for recording that a client's ProfitPad CRM install was exported and destroyed, following [offboarding.md](offboarding.md). Copy it, fill in every field, attach the evidence, and sign.

> **Review before use.** This template records facts: what was done, how, when and by whom. It makes no legal statement and is not legal advice. Whether it meets the client's obligations (under a BAA, HIPAA, state law, or their own policies) is for the client's compliance or legal advisor to decide. Have them review it, and change it as they direct, before it is used.

Write "not applicable" (with the reason) rather than leaving a field empty. Never put client records, patient names or other client data on this certificate; name systems, files and dates only.

---

## 1. Parties

| | |
|---|---|
| Client (legal name) | |
| Client contact (name, role, email) | |
| Service provider | ProfitPad |
| ProfitPad contact (name, role, email) | |
| Agreement(s) this follows (name and date, for example the BAA or services contract) | |
| Certificate number or reference | |

## 2. The install

| | |
|---|---|
| CRM address (`PCRM_URL`) | |
| Install name (`PCRM_INSTANCE`, or "default") | |
| Cloud provider and account or project ID | |
| Region | |
| Server (VM name or ID) | |
| Install folder on the server | |
| Backup bucket (`PCRM_BACKUP_TARGET`) | |
| Bucket protection (versioning, object lock mode, retention policy, soft delete) | |
| Log service the logs were shipped to | |
| Last day the CRM was used | |

## 3. Export handed to the client

| | |
|---|---|
| Archive file name | |
| Size (bytes) | |
| SHA-256 of the archive | |
| Encrypted (gpg AES-256, yes or no) | |
| Exported on (date and time, UTC) | |
| Exported by | |
| Delivered by (method, for example client-owned bucket or SFTP) | |
| Passphrase sent by (method, separate from the archive) | |
| Client confirmed receipt, checksum and that it opens (name and date) | |
| Server copy of the archive deleted on | |

## 4. What was destroyed

One row per item. "Method" is what was done (for example `install.sh --destroy`, `docker volume rm`, `gcloud storage rm --all-versions`, VM and disk deletion in the cloud console). "Evidence" points to an attachment (script output, a listing showing nothing left, a screenshot of the console).

| # | Item | Location or identifier | Method | Date and time (UTC) | Performed by | Witnessed by | Evidence |
|---|---|---|---|---|---|---|---|
| 1 | Backup timer and service | `profitpad-crm[-<instance>]-backup` | | | | | |
| 2 | Containers and their Docker logs | `pc[-<instance>]-*` | | | | | |
| 3 | Database volume | | | | | | |
| 4 | Stored files volume (or `PCRM_FILES_DIR` folder) | | | | | | |
| 5 | Backup staging and status volumes | | | | | | |
| 6 | Caddy certificate and config volumes | | | | | | |
| 7 | `.env`, `db.env`, GCS key file | install folder | | | | | |
| 8 | Export archive copies on the server | | | | | | |
| 9 | Install folder, alert job, nginx site and certificate | | | | | | |
| 10 | Backup bucket objects, all versions | | | | | | |
| 11 | Backup bucket and its credentials | | | | | | |
| 12 | Logs in the log service (and sinks, exports) | | | | | | |
| 13 | VM | | | | | | |
| 14 | Boot and data disks | | | | | | |
| 15 | Snapshots, machine images, backup service copies, recycle bin | | | | | | |
| 16 | Customer-managed encryption key (if any) | | | | | | |
| 17 | Static IP and DNS record | | | | | | |
| 18 | ProfitPad SSH keys and cloud accounts | | | | | | |
| 19 | ProfitPad devices, password manager entries, email and chat checked | each person | | | | | |
| 20 | Other (describe) | | | | | | |

## 5. Items not yet destroyed

Anything that could not be destroyed on the day (for example objects under an S3 Object Lock compliance retention date, a Cloud Storage retention policy, soft delete, a log service's retention period, or a key's scheduled deletion).

| Item | Why it remains | Date it can be or will be destroyed | Who will do it | Confirmed done (name and date) |
|---|---|---|---|---|
| | | | | |

## 6. Exceptions and notes

Anything that differed from [offboarding.md](offboarding.md), anything found on ProfitPad devices or accounts and deleted, or anything the client chose to keep (for example the cloud account, or a bucket used for other things).

&nbsp;

&nbsp;

## 7. Attachments

- [ ] Output of `install.sh --destroy` (step 4)
- [ ] Bucket listing with versions showing nothing from the install left (step 5)
- [ ] Log service deletion or retention record (step 6)
- [ ] Cloud console or CLI listing showing the VM, disks and snapshots gone (step 7)
- [ ] Written statements from each ProfitPad person in step 9
- [ ] Client's confirmation that the export arrived and opens (step 3)

## 8. Signatures

Each person confirms that the rows they performed or witnessed above are accurate.

| Role | Name | Title | Signature | Date |
|---|---|---|---|---|
| Performed by (ProfitPad) | | | | |
| Performed by (client, for steps the client did) | | | | |
| Witnessed by | | | | |
| Accepted by (client) | | | | |
