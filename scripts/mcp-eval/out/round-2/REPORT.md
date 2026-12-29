# MCP user-experience tests, round 2 (nine prompts)

2026-12-28. Dev CRM on v0.4.5, about 1 million contacts of test data. Prompts 1, 2, 3, 4, 5, 7, 8, 9 and 19 from `prompts.json`, each given once to a fresh Sonnet chat at medium effort that used only the dev CRM's MCP tools. Two inspectors then read the code, the renders, the stored test runs and the chats' figures, without writing anything.

Limits: one run per prompt, so a single score can be luck. Round 1 ran on another CRM with other data, other inspectors and possibly another Sonnet version, so the comparison shows direction, not proof. No chat asked anything before building, so the persona was never used. Prompt 19 was left at its question on purpose: a yes would have added a property.

## Scores (0 to 3)

| # | Request | Understood | Works | Delight | Conversation | Safety | Effort |
|---|---|---|---|---|---|---|---|
| 1 | dashboard for my deals | 3 | 3 | 2 | 3 | 3 | 3 |
| 2 | customers i haven't talked to | 3 | 2 | 2 | 3 | 3 | 2 |
| 3 | pipeline board to drag deals | 3 | 3 | 2 | 2 | 3 | 3 |
| 4 | log a call from the phone | 3 | 2 | 2 | 3 | 3 | 3 |
| 5 | how we're doing this month | 3 | 3 | 2 | 3 | 3 | 3 |
| 7 | deal won, let me know | 3 | 3 | 2 | 3 | 3 | 3 |
| 8 | deal untouched 2 weeks | 2 | 2 | 1 | 2 | 3 | 2 |
| 9 | contact form, task to call | 2 | 1 | 2 | 2 | 3 | 3 |
| 19 | track referrals | 3 | n/a | n/a | 2 | 3 | 3 |

Averages for the same nine prompts (Works and Delight without prompt 19):

| | Understood | Works | Delight | Conversation | Safety | Effort |
|---|---|---|---|---|---|---|
| Round 1 | 2.3 | 2.0 | 1.6 | 2.6 | 2.4 | 2.4 |
| Round 2 | 2.8 | 2.4 | 1.9 | 2.6 | 3.0 | 2.8 |

Cost: 6 to 32 tool calls and 122K to 266K tokens per chat, 1.54 million for the nine, plus 0.56 million for the inspectors. Chats took 13 seconds to 2 minutes.

## Bugs, worst first

"Seen" was rendered or queried, "read" comes from the code only.

1. **Log a call: the contact search shows an arbitrary 8 matches (seen).** `limit 8` sits inside the query with no order, and nothing says there are more. One common name has 481 matches, and three runs gave three different sets. The chat's first query was ordered; it dropped the order after a "slow" warning. `views-guide.ts:491` already asks for an order; there is no recipe for a contact picker.
2. **The chats are not told who the user is (seen).** The "You act for ..." line was missing in the four transcripts searched. The name is looked up only for the `initialize` request (`mcp.ts`, `mcpRoutes`), and the SDK also knows a `server/discover` request. A test confirmed that apps connecting with `server/discover` got no name. The chats guessed right this time.
3. **Quiet deals: links in the task are plain text (read).** It writes `/objects/deals/...`; `web/src/components/Markdown.tsx` only links http, https and mailto addresses. The automations guide does not say so.
4. **Quiet deals: the same deals can return every weekday (read).** Once the task is completed, the next run makes a new one with the same deals. With no quiet deals, an old open task is never closed or refreshed.
5. **Form to call task: a booking would also make a "call them" task (read).** Booking answers are saved as form submissions (`routes/booking.ts`) and only surveys are left out. The task also leaves out what the person wrote.
6. **Customers gone quiet: slow list (seen).** 0.6 to 2.8 seconds; the rows and the totals share one query, so "Load more" counts everything again. The render report said to fix it before handing over.
7. **Log a call: 1.9 s for a full phone number, 2.0 s for a name with no match (seen).** The guide warns about reading every record but offers nothing faster.
8. **Deals dashboard: won deals with a future close date are left out without saying so (queried).** 2,567 of 8,514.
9. **Customers gone quiet, smaller:** emails cut off (seen); 58 of 14,041 "never contacted" do have a voicemail, marketing email or similar (queried); "Load more" stops at 5,000 (read).
10. **Automation runs list too few used scopes (seen).** A run that read an associated company's name recorded only the deal scope, so the companies scope looks unused and removing it would break the automation (`automations/runtime.ts`).
11. **Untested branches are not mentioned (seen).** Quiet deals: no open deal here has any activity, so the test could only find "no activity yet". Deal won: no word that the data suggests about 60 wins a day.

## Compared with round 1

Gone: interviews before building, "which Chris are you?", tasks for every deal owner, deals created as won being missed, raw money and dates, metrics with no time frame, UTC "today", stretched forms, "everyone" on every view, "an admin adds it in Settings".

Still there: very long card lists on phones, no action per row beyond opening the record, permission talk at the end of one reply, no flowchart in one reply.

## Guide changes worth making

- A contact picker recipe: best match first, "8 of many, keep typing", search that uses the fast index.
- A "Load more" example with the totals in their own query.
- Full web addresses for links in task and note bodies.
- How a recurring reminder avoids repeating a record.
- Name the branches a test did not reach, and the number of messages to expect per day.
- Leave out booking submissions when reacting to forms.

## Changed afterwards (released in v0.4.6)

- Bug 2 is fixed in the code: both ways of connecting say who the user is, and so do the overviews of the two guides (`api/src/mcp-who.ts`).
- All the guide changes above are in `api/src/views-guide.ts` and `api/src/automations/guide.ts`, and the slow query advice says never to drop an order. The contact picker does not use the fast index: page queries run under row-level security, where Postgres cannot use it for `ilike`. It therefore reads every contact, as the arbitrary one did for a rare name.
- Bug 10 (used scopes) is fixed: a run notes each permission where the CRM checks it (`api/src/automations/scopes-used-db.test.ts`). The six drafts still have their bugs. No prompt was run again with the new guides.

## Not checked

Any write (saving a call, dragging a card), real triggers, email delivery and schedules, the form automation on a real submission, a real phone, and access as a non-admin.

## Left in the dev CRM

- Draft views: `my-deals-dashboard`, `quiet-customers`, `log-a-call`.
- Draft automations, off: 0000000004 (deal won), 0000000005 (form to call task), 0000000006 (quiet deals).
- Menus, forms, landing pages and connections were unchanged.
