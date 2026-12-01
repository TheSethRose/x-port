# Design review: X-Port side panel (extension/panel.html) with the new search, filter and sort controls

A designer's judgment of how the interface looks and reads, separate from the defect findings and the score.

**Register:** product · **Level:** tidy → designed · **Target:** designed

**Direction:** A quiet analysis panel where the numbers lead and controls recede. Each list carries its own sort and count, every row shows where it leads before it is clicked, and X's accent marks only what is active: the tab, a filter that is on, a link.

## The three changes that matter most

1. **Keep the accent for what is active; make selected segments and the main button neutral** (DX-008): Selected segment: fill 16% text colour over the background, text at full text colour, weight 700. Open on X: text-colour fill with background-colour text. Accent text uses a new --accent-text token (accent mixed 38% toward the text colour). Accent fill stays only on the tab underline and chart bars.
2. **A trend row shows how many saved posts it has, and goes where it can** (DX-009): Rows with saved posts end in '3 posts' plus a chevron and open that search. Rows with none end in an external-link icon and open X search for the trend in a new tab. Sub line shortens to 'Sports · seen 2× · 6:32 AM'.
3. **Each list owns its sort; the filter and window sit together above both** (DX-010): Row 1: filter box. Row 2: Kind and Home-tab selects with 24h/7d at the right. 'Rising in your feed' head: title, count, sort select. 'Trends seen' is a folded section holding its own Seen/Rank/Latest control and list.

## Lenses

| Lens | Before | After | Evidence |
|---|---|---|---|
| hierarchy | adequate | strong | Posts: the stats strip and lead numbers are the strongest marks; the selected segment is a quiet grey fill. |
| typography | adequate | adequate | All tabs: 14/13/12/11px system type with tabular numbers; stat labels stay on one line. |
| spacing | strong | strong | All tabs: 12px gutter, 8px inside a section, 18px between sections. |
| color | weak | strong | All tabs: accent fill only on the tab underline and chart bars; accent text only on links, rank badges and a filter that is on. 0 contrast failures in both themes. |
| containers | strong | strong | Cards and lists share one radius, one border and one divider. |
| actions | adequate | strong | Posts: one x in the search field, one reset arrow for filters; Open on X is the single filled button. |
| navigation | weak | strong | Trends: a row ends in 'N posts ›' or an external-link icon, so it shows where it goes. |
| layout | adequate | strong | Trends: Rising leads with its own sort; X trends fold below with theirs. |
| data | adequate | adequate | Trends: Rising shows its count and sort, but a row still gives posts and authors, not the growth it is ranked by. |
| icons | adequate | strong | One stroke set; x, reset, chevron and external each do one job. |
| polish | adequate | adequate | No clipped labels at 320 to 560px; at 320px a post's fifth count wraps to a second line. |
| responsive | adequate | strong | 320, 372, 560px: no sideways scroll, no clipped control text. |
| states | adequate | adequate | Zero results now offer 'All time' and 'Reset filters'; error banner passes contrast in both themes; an empty database was not captured. |
| consistency | adequate | strong | 'Rising in your feed' on both tabs; one row pattern for topics and trends. |
| overall | adequate | strong | Reads as part of X; the numbers lead and each row says where it goes. |

## Improvements

### DX-008 · Keep the accent for what is active; make selected segments and the main button neutral

- **Kind:** refine · **Lens:** color · **Impact:** high · **Effort:** S · **Status:** verified
- **Where:** Posts and Trends segmented controls; Open on X; rank badges, links, active filters (evidence/127-0-0-1-posts-372.png)
- **Before:** Selected segment and Open on X: #1d9bf0 fill with #fff text (3:1). Badges, links and active filters: #1d9bf0 text.
- **After:** Selected segment: fill 16% text colour over the background, text at full text colour, weight 700. Open on X: text-colour fill with background-colour text. Accent text uses a new --accent-text token (accent mixed 38% toward the text colour). Accent fill stays only on the tab underline and chart bars.
- **Why:** The numbers become the strongest thing on the screen and the selected state passes contrast under any X accent.
- **Compared:** Compared before and after at 372px in both themes: the selected segment is a grey fill with full-strength text, Open on X is a text-colour pill, and axe reports 0 contrast failures.

| Before | After |
|---|---|
| ![before](evidence/127-0-0-1-posts-372.png) | ![after](after-1/evidence/127-0-0-1-posts-372.png) |

### DX-009 · A trend row shows how many saved posts it has, and goes where it can

- **Kind:** signature · **Lens:** navigation · **Impact:** high · **Effort:** M · **Status:** verified
- **Where:** Trends tab, Trends seen list (evidence/j3-trend-dead-end-372.png)
- **Before:** Every row: rank badge, name, 'Sports · Seen 2 times · last 6:32 AM', chevron. Nothing says whether any saved post mentions it.
- **After:** Rows with saved posts end in '3 posts' plus a chevron and open that search. Rows with none end in an external-link icon and open X search for the trend in a new tab. Sub line shortens to 'Sports · seen 2× · 6:32 AM'.
- **Why:** The overlap between what X is pushing and what the feed holds is the insight; it should be the row's lead value, not something found by clicking.
- **Compared:** Rows show '2 posts ›' or an external-link icon; counts match the Posts total on all 6 rows with posts.

| Before | After |
|---|---|
| ![before](evidence/j3-trend-dead-end-372.png) | ![after](after-1/trends-open-372.png) |

### DX-010 · Each list owns its sort; the filter and window sit together above both

- **Kind:** refine · **Lens:** layout · **Impact:** medium · **Effort:** S · **Status:** verified
- **Where:** Trends tab (evidence/127-0-0-1-trends-372.png)
- **Before:** Toolbar: filter box, then one row with Seen/Rank/Latest (first list only) and 24h/7d (both lists). Rising list has no sort.
- **After:** Row 1: filter box. Row 2: Kind and Home-tab selects with 24h/7d at the right. 'Rising in your feed' head: title, count, sort select. 'Trends seen' is a folded section holding its own Seen/Rank/Latest control and list.
- **Why:** A control next to its list needs no label to say what it changes.
- **Compared:** Delivered by the parallel Trends change made during this audit, in a different shape than first proposed; captured at 320, 372 and 560px with each sort beside its own list.

| Before | After |
|---|---|
| ![before](evidence/127-0-0-1-trends-372.png) | ![after](after-1/evidence/127-0-0-1-trends-372.png) |

### DX-011 · Cap the rising list and say what the rank is made of

- **Kind:** refine · **Lens:** data · **Impact:** medium · **Effort:** S · **Status:** declined
- **Where:** Trends tab, Rising list (evidence/127-0-0-1-trends-372.png)
- **Before:** 30 rows, no count in the head, sub line '14 posts by 5 authors · up from 2'
- **After:** Count in the head, 8 rows then 'Show all 30'; badge keeps the post count; sub line '5 authors · 2 the week before' or '5 authors · new'
- **Why:** The comparison the ranking uses is visible on each row.
- **Reason:** Superseded by the parallel Trends change: Rising is now the tab's lead list and X trends fold away below it, so capping Rising at 8 would hide the main content. The count was added to the head; the sub line was left as that change wrote it.

### DX-012 · One x per job

- **Kind:** refine · **Lens:** actions · **Impact:** low · **Effort:** S · **Status:** verified
- **Where:** Posts toolbar (evidence/state-zero-results-372.png)
- **Before:** Search x inside the field and a second x at the end of the filter row, both shown when only a search is typed
- **After:** The x stays in the search field. The filter-row button uses a reset icon (counter-clockwise arrow), appears only when Type, Format or Page is set, and resets only those three.
- **Why:** Each button says which thing it clears.
- **Compared:** With a search and one filter: one x in the field and one reset arrow after the filters; reset kept the search text.

| Before | After |
|---|---|
| ![before](evidence/state-zero-results-372.png) | ![after](after-1/state-zero-results-372.png) |

## Applied

4 verified against rendered captures; 0 applied but not yet compared (not counted as improvements).
