# QA and regression checklist: X-Port side panel (extension/panel.html) with the new search, filter and sort controls

Run every case in the stated viewport and state. A case passes only when the expected result is seen; record the evidence.

| # | Finding | Priority | Steps | Expected | Result |
|---|---|---|---|---|---|
| 1 | UX-001 Most trend rows open an empty Posts list with no way forward | P1 | Run drive.mjs: for each trend row read its count, click button rows and compare with the Posts total; assert link rows have an x.com/search href. | On Trends (24h and 7d), no row leads to a Posts list with 0 results: every button row shows a post count of 1 or more equal to the Posts total after the click, and every other row is a link to x.com/search. | verified: Retested on the rebuilt Trends tab: all 6 trend rows with saved posts (7d) show a count equal to the Posts total after the click (Gmail 2, Democrats 1, today only 2, Hermes 3, Spain 1, AR-15 3); every other row is a link to x.com/search with rel=noopener noreferrer (0 bad links). Host test added. |
| 2 | UX-002 Text fails contrast: selected segments in every theme, grey and accent text in the light theme (WCAG 1.4.3) | P2 | Re-run capture.mjs on the eight views plus the light error state; count color-contrast nodes. | axe reports 0 color-contrast violations on Today, Posts, Trends and the error state, in dark and light themes, at 320, 372 and 560px. | verified: capture.mjs with axe on 12 views x 3 widths (36 captures), dark and light, including the light error state and Trends with its list open: 0 color-contrast violations. |
| 3 | UX-003 The author button sits inside the row's open/close control (WCAG 4.1.2) | P2 | Re-run capture.mjs on Today and Posts; run the keyboard pass in drive.mjs. | axe reports 0 nested-interactive nodes on Today and Posts; the author button and the open/close button are both reachable by Tab; the open/close button exposes aria-expanded. | verified: axe: 0 nested-interactive on Today and Posts. Keyboard pass: the handle button and the row's open/close button are separate tab stops; Enter on the row button sets aria-expanded=true and shows the actions; 0 nested controls in the DOM. |
| 4 | UX-004 A search with no results offers no way out | P2 | drive.mjs: search 'zzzznotaword' at 24h with Type=Replies; count buttons in the empty state; click each and read the next request. | With a window other than All or any filter set, the empty state contains at least one button, and pressing it changes the request (since=all, or kind/format/surface=all). | verified: Zero-result search at 24h with Type=Replies shows 'All time' and 'Reset filters'. 'All time' sent since=all; 'Reset filters' sent kind=all and kept the search text. |
| 5 | UX-005 Today's fastest posts and the list behind 'See all' are different lists | P2 | drive.mjs journey 1: compare the two lists. | The three handles under Today's fastest list equal the first three rows of Posts after 'See all', in order. | verified: Today's three (@sundarpichai, @SpaceX, @SpaceX) equal the first three rows of Posts after 'See all', which sent by=speed, dir=desc, since=24h even with a different sort saved. Host test added. |
| 6 | UX-006 Ranked lists do not say what they are ranked by | P2 | drive.mjs: read the section titles, the lead unit, the Rising head count and sort value. | Today's title contains '24h' and its lead unit contains 'likes'; the Rising list head shows a count and a three-way sort with Growth selected; both tabs use the title 'Rising topics'. | verified: Today's title reads 'Fastest in 24h' and the unit 'likes/hr'. Both tabs use 'Rising in your feed'. The Rising head shows its count (30) and a sort. The sort is the four-way select added by the parallel Trends change (Fastest rising, Most posts, Most authors, New first), not the three-way control first proposed. |
| 7 | UX-007 Three controls are smaller than 24px (WCAG 2.5.8) | P2 | Re-run capture.mjs; read targets.under_24px. | capture.mjs reports 0 targets under 24px on all four tabs at 320, 372 and 560px. | verified: capture.mjs: 0 targets under 24px on all 36 captures. |
| 8 | UX-008 Two labels are cut or wrapped at narrow widths | P3 | drive.mjs narrow-width checks. | At 320 and 363px all four stat labels are one line (equal heights), and the sort trigger's text is not clipped for any of the nine sort names. | verified: At 363 and 320px all four stat labels are 17px tall and none is clipped; at 320px none of the nine sort names is clipped. |
| 9 | UX-009 Two identical x buttons clear different things | P3 | drive.mjs: count visible clear controls in both states; read the search value after reset. | With a search typed and no filter set, exactly one clear control is visible; with a filter set, pressing reset leaves the search text in place. | verified: With only a search typed, the reset button is hidden and the field's x is the one clear control. With a filter set it appears; pressing it left the search text 'grok' in place and sent kind=all. |
| 10 | UX-010 The panel has no main landmark and no top heading | P3 | Re-run capture.mjs. | axe reports 0 landmark-one-main, page-has-heading-one and region violations on all four tabs. | verified: axe: 0 landmark-one-main, page-has-heading-one and region violations on all 36 captures. |
| 11 | UX-011 A topic chip's count does not match the list it opens | P3 | drive.mjs: read the section meta. | The 'Rising topics' head on Today shows '24h'. | verified: Today's 'Rising in your feed' head shows '24h'. The chip (14) and the all-time search (20) still differ by design: one is a 24-hour count, the other all time. |
| 12 | UX-012 A change in the result count is not announced (WCAG 4.1.3) | P3 | drive.mjs: type a search and read the status element's text. | An element with role=status inside the Posts panel contains the current match count after each search or filter change. | verified: #posts-live has role=status and read '95 posts' after a search. Not tested with a screen reader. |

## Regression

After any fix, also confirm:

- [ ] Every page or screen listed in a fixed finding's `where` still renders without overflow at each audited width.
- [ ] Other pages that use a changed token or component were opened and compared with their earlier capture.
- [ ] Light and dark themes, if both exist.
- [ ] Keyboard path through the primary journey still completes.
- [ ] Automated accessibility scan shows no new violations against the earlier capture.
- [ ] The project's own lint, typecheck and tests pass.

## Release gate

- [x] No open P0 or blocker finding
- [ ] Every fixed finding is `verified` with a recorded retest
- [ ] Items listed as not tested were accepted by the owner or tested
