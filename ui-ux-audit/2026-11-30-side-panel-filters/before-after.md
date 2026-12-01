# Before and after: X-Port side panel (extension/panel.html) with the new search, filter and sort controls

| | Before | After |
|---|---:|---:|
| Score on tested checks | 81 | 100 |
| Coverage | 82% | 82% |
| Confirmed floor | 64 | 82 |
| Release gate | clear | clear |
| Open P0 | 0 | 0 |
| Open P1 | 1 | 0 |
| Open P2 | 6 | 0 |
| Open P3 | 5 | 0 |

## Confirmed fixed (retested, evidence recorded)

- UX-001 Most trend rows open an empty Posts list with no way forward: Retested on the rebuilt Trends tab: all 6 trend rows with saved posts (7d) show a count equal to the Posts total after the click (Gmail 2, Democrats 1, today only 2, Hermes 3, Spain 1, AR-15 3); every other row is a link to x.com/search with rel=noopener noreferrer (0 bad links). Host test added. [after-1/verify.json, after-1/trends-open-372.png]
- UX-002 Text fails contrast: selected segments in every theme, grey and accent text in the light theme (WCAG 1.4.3): capture.mjs with axe on 12 views x 3 widths (36 captures), dark and light, including the light error state and Trends with its list open: 0 color-contrast violations. [after-1/capture.json, after-1/evidence/axe-127-0-0-1-posts-light-372.json, after-1/evidence/axe-127-0-0-1-trends-open-light-372.json, after-1/evidence/axe-127-0-0-1-error-light-372.json]
- UX-003 The author button sits inside the row's open/close control (WCAG 4.1.2): axe: 0 nested-interactive on Today and Posts. Keyboard pass: the handle button and the row's open/close button are separate tab stops; Enter on the row button sets aria-expanded=true and shows the actions; 0 nested controls in the DOM. [after-1/verify.json, after-1/evidence/axe-127-0-0-1-posts-372.json, after-1/j1-posts-row-open-372.png]
- UX-004 A search with no results offers no way out: Zero-result search at 24h with Type=Replies shows 'All time' and 'Reset filters'. 'All time' sent since=all; 'Reset filters' sent kind=all and kept the search text. [after-1/verify.json, after-1/state-zero-results-372.png]
- UX-005 Today's fastest posts and the list behind 'See all' are different lists: Today's three (@sundarpichai, @SpaceX, @SpaceX) equal the first three rows of Posts after 'See all', which sent by=speed, dir=desc, since=24h even with a different sort saved. Host test added. [after-1/verify.json, after-1/evidence/127-0-0-1-today-372.png]
- UX-006 Ranked lists do not say what they are ranked by: Today's title reads 'Fastest in 24h' and the unit 'likes/hr'. Both tabs use 'Rising in your feed'. The Rising head shows its count (30) and a sort. The sort is the four-way select added by the parallel Trends change (Fastest rising, Most posts, Most authors, New first), not the three-way control first proposed. [after-1/verify.json, after-1/trends-rising-head-320.png, after-1/evidence/127-0-0-1-trends-372.png]
- UX-007 Three controls are smaller than 24px (WCAG 2.5.8): capture.mjs: 0 targets under 24px on all 36 captures. [after-1/capture.json]
- UX-008 Two labels are cut or wrapped at narrow widths: At 363 and 320px all four stat labels are 17px tall and none is clipped; at 320px none of the nine sort names is clipped. [after-1/verify.json, after-1/state-controls-320.png, after-1/state-stats-363.png]
- UX-009 Two identical x buttons clear different things: With only a search typed, the reset button is hidden and the field's x is the one clear control. With a filter set it appears; pressing it left the search text 'grok' in place and sent kind=all. [after-1/verify.json, after-1/state-zero-results-372.png]
- UX-010 The panel has no main landmark and no top heading: axe: 0 landmark-one-main, page-has-heading-one and region violations on all 36 captures. [after-1/capture.json, after-1/evidence/axe-127-0-0-1-today-372.json]
- UX-011 A topic chip's count does not match the list it opens: Today's 'Rising in your feed' head shows '24h'. The chip (14) and the all-time search (20) still differ by design: one is a 24-hour count, the other all time. [after-1/verify.json, after-1/evidence/127-0-0-1-today-372.png]
- UX-012 A change in the result count is not announced (WCAG 4.1.3): #posts-live has role=status and read '95 posts' after a search. Not tested with a screen reader. [after-1/verify.json]

## Design changes confirmed against rendered captures

- DX-008 Keep the accent for what is active; make selected segments and the main button neutral: Compared before and after at 372px in both themes: the selected segment is a grey fill with full-strength text, Open on X is a text-colour pill, and axe reports 0 contrast failures.
- DX-009 A trend row shows how many saved posts it has, and goes where it can: Rows show '2 posts ›' or an external-link icon; counts match the Posts total on all 6 rows with posts.
- DX-010 Each list owns its sort; the filter and window sit together above both: Delivered by the parallel Trends change made during this audit, in a different shape than first proposed; captured at 320, 372 and 560px with each sort beside its own list.
- DX-012 One x per job: With a search and one filter: one x in the field and one reset arrow after the filters; reset kept the search text.

Outcome metrics (conversion, task completion, field performance) change only when measured after release. Nothing above predicts them.
