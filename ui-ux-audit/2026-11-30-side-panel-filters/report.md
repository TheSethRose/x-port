# UI/UX audit: X-Port side panel (search, filter and sort controls)

2026-11-30 · mode audit, with fixes · profile dashboard · access source

## Summary

**Verdict:** All 12 defects found are fixed and retested; the panel is ready to reload and use.
**Release gate:** clear
**Score:** 100/100 on tested checks · coverage 82% · floor 82/100 (was 81/100 at 82% before the fixes). Trust and analytics are weighted 0: a local single-owner tool.
**Primary tasks:** fastest post today: completed · my best post by views: completed · posts behind a trend: completed (was failed) · open a rising topic: completed · check capture: completed. All performed in a harness.
**Confidence:** The real panel files ran against a copy of the real database in headless Chrome; the Chrome side-panel frame, screen readers and load speed were not tested.

**Top risks (all fixed)**
1. UX-001: 9 in 10 trend rows opened an empty Posts list. A trend is a name X showed, not a post.
2. UX-002: selected segments were 3:1 in every theme; grey and accent text failed in the light theme.
3. UX-005: Today's fastest posts and the list behind "See all" used different windows.

**Working well** (keep these)
- One search, filter and sort path: every control applies together, and the stats strip covers all matches (Posts).
- State survives a reopen, and saved values that no longer exist are ignored.
- No sideways scroll at 320, 372 or 560px; keyboard order follows the screen.

**Design:** Now designed (was tidy). The biggest change: selected segments and the main button went neutral, so the numbers lead and X's accent marks only what is active.

**Next step:** Reload the extension at `chrome://extensions` and open the panel on x.com.

## Scope and method

Today, Posts, Trends and Capture at 320, 372 and 560px, dark and light. States: row open, sort menu open, zero results, host error, keyboard focus. Tools: capture.mjs with axe (24 captures before, 36 after), a Playwright script for five journeys and the state checks, source reading, `bun test` (35 pass).

The Trends tab was rebuilt by a parallel change during the audit (Rising first with its own sort and kind/tab filters; X trends folded below). The after state was captured on that new layout.

## Scorecard

| Dimension | Weight | Points | Tested | Open |
|---|---:|---:|---:|---:|
| 01 Strategy and goals | 3.09 | 3.1 | 3/5 | 0 |
| 02 Usability and user experience | 20.62 | 20.6 | 14/14 | 0 |
| 03 Information architecture and navigation | 10.31 | 10.3 | 10/10 | 0 |
| 04 Visual and UI design | 10.31 | 10.3 | 12/13 | 0 |
| 05 Content and microcopy | 6.19 | 6.2 | 6/6 | 0 |
| 06 Mobile and responsive design | 6.19 | 6.2 | 9/11 | 0 |
| 07 Accessibility and inclusion (baseline: WCAG 2.2 AA) | 14.43 | 14.4 | 13/15 | 0 |
| 08 Performance and web vitals | 8.25 | 8.2 | 1/8 | 0 |
| 09 Forms and interactions | 9.28 | 9.3 | 4/4 | 0 |
| 13 Security, privacy, and protection | 5.15 | 5.2 | 2/4 | 0 |
| 14 Technical reliability | 4.12 | 4.1 | 4/6 | 0 |
| 16 QA, documentation, and maintainability | 2.06 | 2.1 | 1/11 | 0 |

This is the skill's own rubric, not a certificate. Scans are a floor: they do not show WCAG conformance.

## Findings

All verified. Full tickets are in developer-plan.md; before and after in before-after.md.

### P1
#### UX-001 · Most trend rows opened an empty Posts list
Trends tab. "Raiders" opened Posts with 0 results and no control to recover; 40 of 44 plain-word trends had no saved post (measured, high). **Fixed:** the host counts saved posts per trend; rows with posts show the count and open that search, rows without link to X search. Counts matched the Posts total on all 6 rows with posts.

![before](evidence/j3-trend-dead-end-372.png)
![after](after-1/trends-open-372.png)

### P2
#### UX-002 · Text failed contrast (WCAG 1.4.3)
Selected segments 3.0:1 in both themes; light-theme grey 4.06:1 and accent text about 2.9:1 (measured, high). **Fixed:** neutral selected fill, darker grey on light pages, accent and red text mixed toward the text colour. 0 contrast failures on 36 captures.

#### UX-003 · Author button nested inside the row's open control (WCAG 4.1.2)
Every post row, 28 nodes (measured, high). **Fixed:** the row is rebuilt; the handle and the open/close button are separate, and the button exposes its expanded state.

#### UX-004 · Zero results offered no way out
Posts (observed, high). **Fixed:** the empty state offers "All time" and "Reset filters" when either would widen the result.

#### UX-005 · Today's fastest posts and "See all" were different lists
Today used first-saved in 24h, Posts used written in 24h (measured, high). **Fixed:** both use the post date; "See all" opens Speed, highest first, 24h.

#### UX-006 · Ranked lists did not say what they were ranked by
"Fastest right now" with unit "/hour"; a rising list with no count or sort; two names for one list (observed, high). **Fixed:** "Fastest in 24h", "likes/hr", "Rising in your feed" on both tabs with its count and a sort.

#### UX-007 · Controls under 24px (WCAG 2.5.8)
Handle 21px, source bar 20px, small segments 22px (measured, high). **Fixed:** all at 24px or more; 0 small targets on 36 captures.

### P3
- **UX-008** Labels cut or wrapped at 363 and 320px. Fixed: "Med. likes", "Med. views"; the sort name fits at 320px.
- **UX-009** Two identical x buttons. Fixed: one x in the search field; a reset arrow for filters that keeps the search.
- **UX-010** No main landmark or top heading. Fixed.
- **UX-011** Chip count (14) differs from the list it opens (20). Fixed by labelling the chips "24h"; the two numbers still differ because one is 24 hours and the other all time.
- **UX-012** Result count not announced. Fixed with a hidden status line; not tested with a screen reader.

## Design review

**Register and level:** product; now designed, target designed
**Direction:** A quiet analysis panel where the numbers lead and controls recede. Each list carries its own sort and count, every row shows where it leads, and X's accent marks only what is active.
**Verdict:** It reads as part of X and the data is now the loudest thing on each screen.
**The three changes that matter most:**
- DX-009: trend rows all ended in the same chevron → rows end in "2 posts ›" or an external-link icon.
- DX-008: blue selected segments and a blue main button with white text → grey selected fill with full-strength text; Open on X as a text-colour pill.
- DX-010: one toolbar sorting only the first list → each list has its sort beside it (delivered by the parallel Trends change).

11 strong, 4 adequate, 0 weak lenses. DX-011 (cap the rising list at 8) was declined: Rising is now the tab's lead list. Full detail in design-review.md.

**Needs the owner:** nothing.

## Not tested

| Area | Why | Next test |
|---|---|---|
| Real Chrome side panel | Captured in a harness page, not the panel frame | Reload the extension and open each tab on x.com |
| Screen readers | Not available in this run | VoiceOver pass on Posts: row button, handle, result count |
| 200% text size on a narrow panel | Only 320px reflow was run | Zoom the panel to 200% at 372px |
| Empty database | The copy database has 475 posts | Point the host at a new database and open each tab |
| Load speed | No timing was taken; an extension page has no field data | Time the first paint and one query in DevTools |
| X accents other than blue | Only X's default accent was run | Switch X's colour setting and check links and badges |
