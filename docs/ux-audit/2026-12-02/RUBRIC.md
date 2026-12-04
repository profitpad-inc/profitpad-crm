# UX audit rubric

The goal: the CRM should feel modern, easy to navigate and understand, and pleasant and elegant to use.

Target: https://crm.profitpad.com (seed data only). Testers judge what is on the screen. They never read the source code.

## The 12 metrics

Score every page or flow you touch from 1 to 5 on each metric that applies, with a one-line reason. 1 = broken or baffling, 3 = works but unremarkable or slightly rough, 5 = as good as the best modern tools.

| # | Metric | What a 5 looks like |
|---|---|---|
| 1 | Orientation | I always know where I am, what this page is for, and how to get back |
| 2 | Findability | My first guess at where something lives is right; few clicks to any goal |
| 3 | Plain language | Labels, empty states, errors and tooltips need no explaining; one term per thing |
| 4 | Visual hierarchy | The main thing on the page is obvious; spacing and alignment are calm and even |
| 5 | Consistency | The same control looks and behaves the same everywhere |
| 6 | Feedback | Every click is acknowledged; loading, saving and success are always visible |
| 7 | Forgiveness | Mistakes are easy to undo; destructive actions confirm; validation says how to fix |
| 8 | Speed for regulars | Keyboard, bulk actions, search palette and URL state make repeat work fast |
| 9 | Craft | Type, color, icons, hover and focus states, motion and dark mode feel current |
| 10 | Delight | Moments that feel good; nothing feels heavy or fiddly |
| 11 | Accessibility | Contrast, focus rings, tab order, labels, touch target sizes |
| 12 | Small screens | Phone (375px) and tablet (768 to 1024px) feel designed, not squeezed |

## Hard measurements

Take these with page JavaScript, the console log and the network log, wherever they apply to your area:

- Clicks taken versus the shortest possible path, for each task you attempt
- Navigation timing: `performance.getEntriesByType('navigation')[0]` on first load, and wall-clock time from click to settled content for in-app navigation
- Console errors and failed network requests (status 4xx or 5xx) per page
- Horizontal overflow: `document.documentElement.scrollWidth > document.documentElement.clientWidth`, and any element wider than the viewport, at the widths your brief names
- Text contrast ratio of body text, muted text, placeholder text and button text against their backgrounds (WCAG: 4.5 for normal text, 3 for large text)
- Controls taller than 30px at phone width (house rule: compact 30px buttons, dropdowns, tabs and rows on phones; do not flag them as small touch targets)

## House rules (a violation is always a finding)

These were decided earlier and should hold everywhere in the app:

1. Every checkbox is drawn as a toggle switch, except row picking in tables
2. Dropdowns are the app's own menu-style control, never a native `<select>` list
3. Confirmations and alerts use the app's own modal, never the browser's `confirm` or `alert` dialog
4. Loading states show a spinner, never plain "Loading…" text
5. Every Save button is greyed out until the form actually changes
6. Paths through menus are written with ` > `, for example "Settings > Connected apps"
7. Connections between records are called "associations", never "links"
8. Search boxes on pages keep their text in the URL (`?s=`), and table filters in `?filters=`; pickers inside modals are exempt
9. On phones, every record page is tabbed, with a Properties tab first and selected by default
10. Browser autofill and password managers do not offer to fill CRM fields

## Finding format

Report each finding in exactly this shape:

```
### <short title>
- Where: <full URL, and viewport width if not desktop>
- Steps: <numbered steps to reproduce from a fresh page load>
- Saw: <what happened, quoting on-screen text exactly>
- Expected: <what a polished product would do>
- Metric: <number and name from the table>
- Severity: blocker | major | minor | polish
- Fix: <concrete suggestion>
- Effort: S | M | L (your guess)
- Confidence: saw it myself twice | saw it once | inferred
```

Severity: **blocker** = a task cannot be finished or data is lost; **major** = a typical person would be confused, slowed or misled; **minor** = noticeable roughness; **polish** = a small touch that would raise the feel.

Only report what you saw on the screen. Never invent a finding, a quote or a number. If you could not reach or test something, say so in a "Not covered" list.

## Final report from each tester

1. Scores: a table of the pages or flows you covered against the metrics that applied, with one-line reasons
2. Measurements: the numbers you took
3. Findings: in the format above, most severe first
4. Already great: things that work well and should not be changed
5. Big ideas: up to five larger changes that would most raise the feel of your area
6. Not covered: what you could not reach, and why
7. Cleanup: what you created and whether you removed it
