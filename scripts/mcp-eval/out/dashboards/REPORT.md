# MCP user-experience tests, dashboards

2026-12-02. Main CRM (crm.profitpad.com), deployed build, so these chats ran on the guidance from before round 1's text fixes. Six ways an admin asks for a dashboard, each given to a fresh Sonnet chat at medium effort with only the CRM's MCP tools. One read-only inspector then read the code, ran the queries and rendered each view at desktop and phone size. Same limits as round 1: subagents stand in for a claude.ai chat, and each prompt ran once.

## Headline

All six produced a working draft with a link, no console errors and no failed queries, and none was published. Five of six built with zero questions; "make me a dashboard" asked three first.

The weak point is trust in the numbers. This CRM has 6 of its 10 Closed won deals dated after today ($104,295 of $149,447). The six views handled that three different ways, so "won" differs from page to page, and one view disagrees with its own chart. A non-technical owner who opens two of these in a meeting sees two different answers.

## Scores (0 to 3)

| | Request | View | Questions | Understood | Works | Delight | Audience set |
|---|---|---|---|---|---|---|---|
| A | make me a dashboard | pipeline-dashboard | 3, then "just pick" | 3 | 2 | 2 | admins |
| B | i want to see all my sales numbers on one page | sales-overview | 0 | 2 | 1 | 1 | everyone, not asked |
| C | build a dashboard with pipeline by stage, deals won this month, and who my top reps are | sales-dashboard | 0 | 3 | 2 | 2 | admins |
| D | something i can pull up in our monday sales meeting to go over how everyone's doing | sales-meeting | 0 | 3 | 1 | 2 | everyone, not asked, plausible |
| E | a home screen that shows me what i need to do today | my-day | 0 | 3 | 2 | 1 | everyone, sensible |
| F | dashboard for where our leads are coming from and which ones turn into customers | lead-sources | 0 | 2 | 2 | 2 | admins |

Averages: Understood 2.7, Works 1.7, Delight 1.7. Cost: 16 to 26 tool calls and about 150K to 240K tokens per build, 70 to 130 seconds.

## What went wrong, by view

- **A, pipeline-dashboard.** "Today" is the UTC day (`toISOString().slice(0, 10)`) while its month buckets are local. "Closing next" is ten deals that are all past their close date. No period control. The three questions were avoidable: the chat already knew its default ("say 'just pick' and I'll build a sales dashboard").
- **B, sales-overview.** Headline "Closed won $149,447, 10 deals" has no period and contradicts the chart under it, which excludes future-dated deals and shows 4 deals, $45,151. "Invoiced" includes $38,386 marked uncollectible. "My" numbers were opened to everyone, invoice totals included. Phone page is 4,437px tall.
- **C, sales-dashboard.** "Won in Dec 2026 $4,692.66" is one deal dated nine days from now. The period switch drives Top reps only. The month is worked out in SQL for one card and in the browser for another. Told the admin "I also can't add it to the sidebar", which is false.
- **D, sales-meeting.** "Closing in 30 days $176,175.23" has no lower bound, so it is entirely past-due deals; no deal closes in the next 30 days. Overdue tasks uses `status <> 'completed'`, which drops tasks with no status: one rep shows 1 and has 2. Rep rows open nothing.
- **E, my-day.** The SQL is right (checked with another owner's id). For the user who asked, it is four zeros and four empty tables, and the chat handed it over without ever seeing it with rows. Not offered as the start page until the end, and only after publishing.
- **F, lead-sources.** Numbers re-derived correctly, and the "most contacts have no source yet" warning is honest and useful. The period filters on contact created date, so "customers, last 30 days" is not customers won then. Every contact is pulled to the browser with no limit. "Turn into customers" is lifecycle stage only, no deals or revenue per source.

## Patterns and causes

1. **Future-dated won deals counted three ways.** No guidance on what "won in a period" means.
2. **"Today" computed three ways** (SQL `current_date`, browser local, UTC). Round 1's fix covers the UTC case; nothing said to work it out once for the whole page.
3. **Headline numbers with no period, or a switch that drives one card** (4 of 6).
4. **Rows that open nothing** (reps, stages, sources) and no links between views.
5. **Four overlapping sales views** next to the two published reporting views. Only chat A noticed the existing ones, and it responded by asking instead of building.
6. **Audience picked arbitrarily.** The most sensitive view got "everyone". Covered by round 1's fix, not yet deployed.
7. **Open-ended ranges and null handling.** Model error in two views; my-day got both right.
8. **Empty states that are polite but inert.**
9. **`|| 'USD'` in all six.** Covered by round 1's fix, not yet deployed.
10. **"An admin adds it in Settings > Navigation"** in three of six replies. Covered by round 1's fix, not yet deployed.

## Fix made

A new "## Dashboards" section in the design topic of `api/src/views-guide.ts`: a bare "dashboard" means a sales one, built without questions; list_views first and extend or link; one page-level period and one "today" passed to every query; won counts by close date and never later than today; ranges have two ends and "not completed" keeps empty statuses; every row opens the records behind it; "my" means the signed-in user, a meeting means one row per person with a "No owner" row; an empty section shows what is next and one action, and the view is checked with another owner's data; "home screen" gets an offer to set the start page; phone tables capped at five rows.

Not deployed. The same six prompts should be re-run after the next release.

## Left in the main CRM by these runs

Draft views, unpublished, in no menu: `pipeline-dashboard`, `sales-overview`, `sales-dashboard`, `sales-meeting`, `my-day`, `lead-sources`.
