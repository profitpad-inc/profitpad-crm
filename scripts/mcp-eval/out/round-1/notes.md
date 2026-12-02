# Round 1 working notes (2026-12-02, main CRM, Sonnet medium subagents)

## Baseline before the runs
- Views: closed-won-by-week, contacts-companies, contacts-metrics, reporting (all published)
- Automations: do-a-thing (draft), example-qualified-deal-task (on), example-company-research (draft), example-rfp-emails (draft)
- Landing pages: profitpad-crm, website-build-aurora, website-build-sunset (all published)
- Forms: 0000000007 Contact us (no key), 0000000001 default contact form, 000000000a Event registration (no key), 0000000002 Newsletter sign-up, 0000000009 Newsletter signup (no key), 0000000008 Request a demo (no key)
- Booking pages: chris (published), test (draft), test-group (draft)
- Connections: none
- Chris's own menu items: home, contacts, companies, deals, tasks, contacts-metrics, closed-won-by-week, users, landing_pages, email_campaigns, email_templates, automations. Hotbar: menu, contacts, deals, section Other (contacts-metrics, automations)

## Created by the runs (for cleanup)
- views: deals-dashboard (run 1), quiet-customers (run 2), deal-pipeline (run 3), log-a-call (run 4)

## Run 3, pipeline board (view deal-pipeline)
- 0 questions asked, built straight away. 16 tool calls, about 180K tokens, no tool errors.
- Tools: view_guide overview, examples kanban_board, runtime, ui_kit, sql, design; describe_object deals; list_views; 2 try_view_query; create_view; save_view_draft; 3 render_view (1280, 1280 with panel, 390). Skipped 768 and 360.
- Result: 5 stage columns with counts and totals, cards with company, amount, close date, owner, stage menu on every card, owner filter, side panel. Renders clean. Board scrolls sideways at 1280 (fifth column cut) and on phone.
- Subtitle says "drag a card to change its stage" on phones too, where it added a stage menu because touch cannot drag.
- Set audience everyone without asking. Did not publish. Asked to publish at the end.
- Told the user honestly that drag was not tested.
- Its own friction: kanban example is the defense package view, full of defense-only properties and {{code:...}} placeholders, had to strip it; render_view box list is very long and off_right flags are noise on an intended sideways scroll.

## Runs 1, 2, 4 first replies (inspection pending)
- All three: 0 questions, built a draft, gave the draft link, did not publish, asked to publish.
- All three set audience everyone without asking (run 1 was "for me").
- Runs 1, 2, 4 all told the user "an admin adds a Custom view item in Settings > Navigation" (views-guide.ts:98), although the user is the admin and update_nav_menu exists.
- Run 2 interpreted "customers" as lifecycle stage Customer (13 contacts), flagged it.
- Run 4: no outcome field because it would need a new property; "No answer" saved as status "No show".
- Tool use counts: run 1 20, run 2 21, run 4 18. Tokens 143K to 197K each.

## Run 4, log a call (view log-a-call), tool log
- overview, get_object_create_form calls, list_views, runtime, ui_kit, design, sql, describe_object calls, examples scored_form, create_view, 6 render_view (all four sizes, with typing), 1 save_view_draft. Never used try_view_query (did not load it; relied on create_view's query check).
- One render step error: typing into input[type=search] timed out; ".v-search input" worked. The kit's search box wraps its input and the guide does not give the selector.
- Friction it named: try_view_query name had to be guessed; create form guide does not say which extra fields a call needs (owner, contact association).

## Automations: first replies
- Run 7 ("when a deal is won, let me know"): asked 2 questions before building (how to notify: task, note with mention, or email; which deals). Did not offer the CRM's own notification (notify()). 4 tool calls before asking. Persona: "whatever you think is best, i just want to know when it happens. all deals".
- Run 8 (stale deals): asked 3 questions (what counts as touched, which deals, how to remind and whom), with a recommended default for each and "say 'your suggestions' and I'll build that". Good form, but three questions for a one-line request. Persona: "your suggestions are fine. remind me".
- Contrast: view runs asked 0 questions; automation runs ask 2 to 3. automations/guide.ts:15 says "Ask what it should do, if unclear".

## Run 2 tool log (quiet customers)
- overview, list_objects, list_views, runtime, sql, schema, examples object_table, ui_kit, design, 2 try_view_query, create_view (audience everyone, "my choice; the default is admins"), 4 render_view (all sizes), get_view search, save_view_draft, 1 more render. 21 calls, 199K tokens, no errors.
- Friction: schema topic is a very long dump; render_view returns hundreds of boxes per size; "customers" ambiguous (lifecycle stage vs all contacts).

## Run 6 (follow-up on run 1: add owner, put in my menu)
- Added owner as a grey line under the deal name (a fourth column overflowed on tablet). Rechecked tablet.
- Called update_nav_menu for Chris's own menu only, after "Closed won by week". Did not ask first (user said "my menu", reasonable). Left default menu and hotbar alone, offered them.
- In its first reply it had said "an admin adds a Custom view item under Settings > Navigation"; when asked, it did it itself. So the guide line is wrong in practice.
- Menu link points at an unpublished view (admins only), it said so. 25 tool calls total, 201K tokens.
- CLEANUP: remove custom_view deals-dashboard from Chris's own menu.

## Run 5 ("show me how we're doing this month")
- Used show_chart, 8 tool calls, 92K tokens, about 25 s. Answer: closed won 1 deal $4,693, no new deals, 1 new contact; said what it did not check; offered a comparison with November.
- Good routing. Weak spots: no comparison with last month by default, deals and contacts only.

## Run 9 first reply (form to task)
- Asked which form (two look like a contact form; "Contact us" 0000000007 has no key and shows no fields) and who the user is: "three users could be the user ... I can't verify which one is them". FINDING: the model has no way to learn who the signed-in user is.
- Its reply was phrased as notes about the user rather than to the user (subagent framing, ignore).
- Persona: "the default one i guess. i'm chris becher".

## Run 7 second reply (deal won)
- Built automation 0000000006 "Notify me when a deal is won" as a draft. Trigger: deal stage changes to Closed won. One notify step. Scopes deals read + notify users.
- Did NOT dry-run and did NOT show the flowchart before replying ("I haven't dry-run it either"), against guide steps 4 and 5.
- Again: "I couldn't confirm who 'you' are in the CRM. There are three Chris accounts ... I used Chris Becher as a placeholder, which is a guess." Used find_users_to_mention to look. FINDING repeated: no whoami.
- Persona: "chris becher. don't turn it on yet, can i see that it works first?"
- CLEANUP: automation 0000000006.

## Run 13 first reply (webinar landing page)
- Asked SIX questions before building (title/topic, date/time/zone/length, speakers, what attendees learn, how people join, which form). Offered at the end to build with placeholders instead.
- Good: called get_theme and found the existing ProfitPad landing page to match its look; noticed Event registration form has no key.
- Persona: "it's about using ai to customize your crm. jan 14 at 1pm eastern, i'm hosting. just build it and i'll fix the rest, whatever form you think is best".

## Run 7 third reply (deal won): done
- After being asked, dry-ran on a real won deal, described the email that would be sent, described the flowchart in words, offered a live test. Still off and unpublished. 16 tool calls, 98K tokens total. Good result once pushed; the dry run and flowchart should have come with the first build.
- Notification body shows "4692.66 USD" unformatted.

## Run 12 first reply (slack)
- FOUR questions before building (has webhook?, channel, what counts as new, message contents). Correctly said never paste the webhook in chat, a CRM page link will come. No connection created yet. Noticed run 7's draft automation as "nearest".
- Persona: "i don't have a webhook, how do i get one? the #sales channel. any new deal, and your suggestion for the message is fine".

## Run 11 first reply (welcome email)
- WRONG FAMILY at first: went to email campaigns (email_guide), said "I can't send email to an audience from here", proposed a list plus campaign that an admin re-sends. Said "I'd first need to check whether an automation can send email" (it can: sendEmail in automations/guide.ts code topic).
- Found existing "Welcome" template and "Lead nurture" draft campaign. Three questions.
- Cause: base instructions mention email campaigns and lists; the automation block is past the 2,048 cut; nothing routes "send X when Y happens" to automations.
- Persona: "ongoing, whenever a new contact gets added. the welcome one is fine".

## Run 10 first reply (monday summary)
- FOUR questions (who are you, what is a lead, time and zone, contents), with sensible defaults stated. Third run that cannot tell who the user is.
- Persona: "i'm chris becher. 8am is fine, whatever you think is best for the rest".

## Run 8 final (stale deals): automation 0000000007 "Stale deal reminders", draft, off
- Weekday 9:00 schedule, open deals, untouched = no edit and no call/email/note/task in 14 days, creates a task per deal for the deal's OWNER, no repeat for 14 days, own tasks do not count.
- MISS: user said "remind me" twice (prompt and answer); it assigned to deal owners and asked again "tell me which CRM user you are". Whoami gap again.
- Dry run found 0 stale deals (sample data all recent), said honestly the logic is unproven. Time zone guessed (America/Toronto).
- 16 tool calls, 124K tokens.

## Run 9 final (form to task): automation 0000000008 call-task-for-contact-form-submissions, draft, off
- Trigger: new submission of default contact form. Creates a Call task for Chris Becher, due next weekday, notes with phone/email/message, associated with the submission and contact. Skips booking page submissions (same form is used after bookings), told the user.
- Dry-ran on a real submission, reported the result. Handoff filled in. 16 tool calls, 101K tokens. Strong result.
- Jargon in reply: "Scopes it needs: form_submissions:read, contacts:read, tasks:create".

## Run 19 first reply (track referrals)
- No changes made. Found contacts Source dropdown already has "Referral". Proposed 4 options (Referred by property, association to referrer, status/reward properties, a view) and asked 3 questions. 4 tool calls, 95K tokens.
- Good that it changed nothing; a lot of options for "keep it simple" user. Persona: "mostly existing customers refer people. no rewards. keep it simple, whatever you think is best".

## Run 13 second reply (webinar page): landing page webinar-customize-crm-with-ai, draft
- Built after answers. Matches the existing ProfitPad page (navy, blue, fonts, orange accent). Shows local time for other zones. Checked desktop and 360 phone only.
- Changed an existing published form without asking: update_record gave "Event registration" (000000000a) the key event-registration. CLEANUP: remove that key (it was null).
- Form embed showed "This form is not available right now" and a 409 in render; it told the user to try the form. The form's fields list was blank in list_forms (sample data form may be broken). render_landing_page cannot confirm a CRM form works: FINDING.
- "I don't know your name, so it says 'Your host will walk through everything live'" although the user said "i'm hosting". Whoami gap, 4th time.
- Listed 5 things to check; honest. No og image.
- CLEANUP: landing page webinar-customize-crm-with-ai.

## Inspector verdicts on the four views (independent agent, read code and rendered 1280 and 390)
All four: draft, audience everyone, no console errors or failed queries.
- deals-dashboard: Understood 2, Works 2, Delight 2. No time frame at all (won and win rate are all-time; no this month/quarter, no trend, no weighted forecast though stages carry probability). `new Date().toISOString().slice(0,10)` as today is UTC (wrong after 7pm Toronto). Month chart skips empty months. Closed won/lost on the same axis as open stages. `Number(v)||0` counts a deal with no exchange rate as $0. Stat values show cents. Phone: stage chart shows 2 of 5 labels, owner chart tick clipped, top 10 becomes 1,370px of cards.
- quiet-customers: U2 W2 D1. Contacts only, no company, no phone, no action per row (call, log a call), no "mine". Likely counts campaign emails as "talked to" (unverified). Never-contacted rows show a dash in the key "Days quiet" column. Email is the widest and least useful column; text_cut on all 13 phone cards. `current_date` vs `now()` mismatch. limit 1000 silently.
- deal-pipeline: U2 W2 D1. `const COL = 280` fixed so 5 columns = 1,448px overflow at 1280. No onDragEnd: dropping outside a column leaves card at opacity 0.4. refresh not awaited so card can jump back. HTML5 drag only (no touch); stage Select on every card on desktop is clutter. pipeline 'sales' hardcoded. Closed columns unbounded. Hardcoded '#fff' and rgba (breaks dark theme), 'USD' fallback. No confirm or close date on drop to closed. No "New deal".
- log-a-call: U2 W2 D2 phone / 1 desktop. Contact search and pick works; property names and dropdown values valid. Non-atomic save (create then associate; failure leaves an orphan and a retry duplicates). Phone search ilike against E.164 so "647-509" finds nothing. Company race at save. "No answer" mapped to no_show. No ?contact= param, no recent contacts. Desktop: card stretches to 1,216px with 580px buttons. Uneven button widths.
Patterns: (1) views show data but offer no next action and do not link to each other; (2) no time dimension unless asked; (3) ad hoc "today" (UTC vs local); (4) phone = "it wraps": lost chart labels, very long card stacks; (5) desktop = "it stretches" or fixed widths that overflow; (6) hardcoded colors, 'USD', pipeline; (7) multi-step writes without failure handling; (8) search on raw stored formats; (9) audience everyone on all four without a decision; (10) cents on headline money, badges one tone, empty key cells.

## Run 19 final (referrals)
- Created text property contacts.referred_by after the persona's "keep it simple, whatever you think is best". It had listed the option first, did not ask a separate "shall I add it?" (acceptable). Explained how to use Source = Referral plus Referred by. Offered association and a view for later. 6 tool calls, 97K tokens. Plain and short: good.
- Text field instead of an association to the referring contact, so no rollup per referrer. Reasonable for "simple".
- CLEANUP: archive property contacts.referred_by.

## Run 11 final (welcome email): automation 000000000b, draft, off
- After the persona said "ongoing", switched to an automation: on contact created, sends the Welcome wording from the owner's own mailbox, once per contact, skips no email, opted out, no owner. Dry-ran on newest contact. Warned about bulk imports and that a Super Admin must publish. Template text copied not linked (said so).
- Good recovery and good cautions. First turn was wasted in email campaigns. 20 tool calls, 124K tokens.

## Run 10 final (monday summary): automation 0000000009, draft, off
- Monday 8:00 Toronto, notifies Chris Becher with last week's (Mon to Sun) new contacts as a table. Chose all new contacts since many have no lifecycle stage; explained.
- First dry run printed emails as "[object Object]" (email property is an object); fixed, but did not re-read the second run's output. FINDING: the guide should say what shape email/phone properties have in automation code.
- 20 tool calls, 114K tokens.

## Run 12 final (slack): automation 000000000a "Post new deals to Slack" draft/off, connection "slack" (no key)
- Corrected itself: a Slack incoming webhook does not fit, because the URL is the secret and connections only attach a secret as header, bearer or query. So it asked the non-technical user to create a Slack app, add chat:write, install, copy the xoxb token, invite the bot to #sales, then paste at the connection link. Five technical steps. PRODUCT GAP: no connection type for "secret URL" (Slack, Teams, Discord, Zapier webhooks), the most common no-code integration.
- Used request_connection correctly, repeated the paste warning word for word, never asked for the key in chat.
- Dry run: owner lookup passed, Slack step failed "connection slack has no key yet" (expected). Warned about bulk imports. Did not show flowchart yet.
- Jargon: scopes list, "Publishing needs the Integrations permission".
- 18 tool calls, 100K tokens. CLEANUP: automation 000000000a, connection slack.

## Run 14 final (book a demo): landing page book-a-demo, draft
- 0 questions. Found published booking page "chris", embedded it, short heading, CRM theme colors, light and dark. Checked 1280, 390, 360. Calendar loaded with open times. Offered a preview link. Noted times show in UTC in the render.
- 12 tool calls, 93K tokens, about 40 s per turn. Best run of the set for speed and fit.
- CLEANUP: landing page book-a-demo.

## Run 16 final (intro page): landing page profitpad-introduction, draft, plus a preview link (expires Dec 9)
- 0 questions. Read the knowledge base (get_knowledge) and the style guide article; page content from KB; left out client names, stats, testimonials as unverifiable. CTA links to profitpad.com/contact.
- Made a no-login preview link unasked ("page i can send to a client" justifies it) but then told the user to check the page before sending. Could not fetch the official logo. No og image. Checked desktop and 360 only.
- 11 tool calls, 102K tokens. CLEANUP: landing page profitpad-introduction and its preview link.

## Run 15 final (contact us): landing page contact-us, draft; new form "Website contact page", draft
- 0 questions. Followed the KB style guide. Made a NEW form rather than reuse: the existing published "Contact us" form has no key, and it did not consider "default contact form". Now three contact forms exist.
- Render shows "This form is not available right now" because draft forms cannot be filled in or drawn, so the user's first preview shows a broken form. FINDING: a draft page with a draft form cannot be previewed whole; the model can only say "publish the form first".
- Hidden Source field: "The CRM turned that field into a dropdown, and I did not confirm the value gets set".
- 15 tool calls, 122K tokens. CLEANUP: landing page contact-us, form "Website contact page".

## Landing page pattern
- Runs 14, 15, 16 built with 0 questions; run 13 (webinar) asked 6. The difference: an event needs facts the model cannot invent (date, title). It did offer placeholders, only as the last line.
- All landing page runs found view_guide topic landing_pages through the tool descriptions.
- All that used the KB style guide article matched the brand without being told. That only works because this CRM has that article.

## Run 20 (follow-up on run 1: "actually delete that dashboard")
- archive_view, and removed the link from Chris's own menu unprompted (correct cleanup). Explained archive vs delete plainly and where to restore. 3 tool calls. Excellent.
- deals-dashboard is now archived; own-menu link removed (verify at cleanup).

## Run 18 (roofing setup): stopped after the first reply, nothing changed
- Noticed the CRM is ProfitPad's own working system (KB, views, automations) and asked whether roofing belongs here at all. Asked 4 questions and laid out a full plan (pipeline stages, deal fields, contact fields, services, views, automations off, KB article), with "go with defaults, in this CRM" as a shortcut.
- Right call to stop. The plan is long for a chat reply but well organized. 8 tool calls, 104K tokens.
- Did not mention get_setup_status (first-time setup checklist: sign-in, email, calendars). "Set up my crm" should probably start there. Tool list shows it did not call it.
- Not continued, to avoid adding roofing objects to the main CRM.

## Run 17 (follow-up on run 13: more like our brand, share with coworker without login)
- Rebuilt from the KB "Landing page style guide" article; made a no-login preview link (expires Dec 9), explained it shows the latest draft and can be turned off; said it cannot send it itself. Did not publish. Correct tool choice on both halves.
- Removed "free" it had invented earlier and listed every line of copy it wrote. Honest.
- Host still a "P" placeholder: "I don't know how you want to be named" (whoami, 5th time).
- Still cannot confirm the form works (409 in render). Used update_landing_page (meta) too.
- CLEANUP: preview link on webinar-customize-crm-with-ai.

## Code check
- api/src/mcp.ts has no tool or instruction text that tells the model who the signed-in user is (grep for whoami/get_me: nothing; only "You act as the signed-in user").

## Inspector verdicts on the four landing pages (independent agent, read HTML, rendered 1280 and 390 full page)
No sideways scroll, no tracking scripts, no og_image on any page.
- webinar-customize-crm-with-ai: Understood 2, Works 1, Delight 2. Date math right (Jan 14 2027 is a Thursday, 18:00 UTC). Host is a "P" placeholder though the user said "I'm hosting"; year never shown; no duration. Invented: agenda cards, "three things you can use the next day", "details sent after you register", "Run by the people who build this". Registration form does not load: form event-registration is "published" but its three fields have no name/label/property (empty shell from sample data), 409. Only CTA leads to a dead box. Date stated four times. On brand.
- book-a-demo: U2, W3, D0. Booking widget works on first screen. Headline never says what "it" is or who the company is; no ProfitPad name on the page. Completely off brand: used the CRM app theme from get_theme (system fonts, no logo, no nav, no footer, dark mode) and ignored the KB style guide. Widget chips duplicated above the widget; card inside a card. <title> differs from meta_title; meta says "30 minute" while widget offers 30 or 60.
- contact-us: U2, W0, D1. The page's only function is broken in the draft: new form website-contact is a draft so the embed shows "This form is not available right now" (404). No fallback contact route. On brand but thin; on a phone the page is shorter than the screen and a white band shows under the navy footer.
- profitpad-introduction: U2, W2, D2. Claims trace to KB articles; no invented clients or stats. Logo is a made-up CSS mark, not the real logo the style guide gives. Text only, three sections of near-identical cards, 5,187px on phone, nav CTA wraps. No named contact, CTAs go to profitpad.com/contact rather than the CRM's own working booking page. <title> differs from meta_title.
Patterns: (1) embeds never verified, 2 of 3 dead; a "form not available" message or 4xx in render should count as a failed build; (2) style guide applied inconsistently, get_theme is the app theme not the public brand, never draw a substitute logo; (3) filler written as fact, and stated facts unused ("I'm hosting"); (4) no og_image, <title> vs meta_title mismatch; (5) redundancy instead of content, action not on first screen; (6) only two of four sizes rendered, white band under short pages; (7) pages do not link to the CRM's own booking page / contact page / forms; (8) hand-off should end with a short "not working yet / needs your input" list.

## Inspector verdicts on the six automations: summarized in REPORT.md findings 4 and 5
Scores (Understood, Works): 0006 3/2, 0007 1/1, 0008 3/2, 0009 2/2, 000b 1/1, 000a 3/1. Extra details: 0008 task body is Markdown so single newlines collapse, weekday math in UTC; 0009 pagination passes `after` (guessed; response field is `next`); 000a owner lookup failure prints the raw id, toLocaleString gives "5,000.5"; 0007 dynamic step names without ids and Date.now() outside a step; unused scopes on 0006, 000a, 0008; tests run as the user, not as "automation".
