# Reading the captured data

The X-Port extension saves the posts and trends the user saw on X into a local SQLite file. The `xport` CLI reads it. Run `xport status` first: it shows row counts, the last capture time and any capture failures.

## What the data is and is not

- It holds only what was drawn on the user's screen. It is their feed, not a sample of X.
- Counts are as of the moment a post was seen. A post seen again later gets a new sighting with new counts.
- Follower counts exist only for authors whose profile page the user opened.
- Use it to find topics and examples. The [measured] lines in [voice.md](voice.md) come from it through `scripts/tune.py`. Nothing else in the writing guidance changes with it.

## Commands

Output is compact text. Add `--json` for JSON. Shared filters: `--since 24h|7d`, `--limit N`, `--surface`, `--context`, `--author`, `--lang`, `--kind`, `--min-likes N`.

| Command | Gives |
|---|---|
| `xport today` | Fastest posts of the last 24 hours, trends seen, searches run, rising terms |
| `xport top --by speed\|likes\|views\|rate\|lift\|projected` | Ranked posts. Default is `speed` |
| `xport search <words>` | Full-text search |
| `xport topics` | Rising phrases, words, hashtags and link domains against the prior period, each with its post count, author count and top post. Default window 7 days |
| `xport author <handle>` | An author's saved posts, median and best likes, followers if known |
| `xport thread <id>` | A post and its saved replies |
| `xport trends` | Trends seen, how often, and best rank |
| `xport sql "<select ...>"` | Read-only SQL |
| `xport schema` | Tables and columns |
| `xport status` | Counts, file size, last capture, health by page type |

Values: `--kind` is `post`, `reply` or `quote`. `--surface` is `home`, `search`, `explore`, `post`, `profile`, `bookmarks`, `likes`, `list`, `community`, `top_posts` or `other`. `--since` filters on when the post was first seen. `--context` is where on the page type the post was seen: the Home tab name (`Following`, `For you`, or a pinned tab such as `AI`), the query on a search page, or the ranking on the top posts page as window, metric and country (`24h · likes · USA`; metrics are `likes`, `replies`, `quotes`, `bookmarks`, `shares`, `video views`). `today`, `top` and `topics` accept it.

## How topics are counted

- A topic needs 2 or more authors behind it; a single word needs 3. One author repeating a term is not a topic.
- Only a post's own text counts. Text it quotes belongs to the quoted post.
- A phrase outranks a single word, and a word mostly covered by a phrase is dropped in its favor.
- Everyday words never stand alone as a topic.
- `prior=0` means the term was not seen in the 7 days before the window. In the first week of capture that is true of everything, so read `posts` and `authors` instead.

## Ranking terms

- `speed`: likes per hour of age at the first sighting. Finds posts that are moving now.
- `projected`: views at 48 hours old. Real for a post last read past 48 hours. For a younger post it is an estimate: the latest views divided by the share of 48-hour views that captured posts had usually reached at that age. A post last read under 2 hours old gets a rough estimate, flagged `rough` in `--json` and shown with `~` in the panel: tested against later counts, it missed by about 70% typically. No estimate when the views are 0 or no captured post was read at that age and again later.
- `rate`: likes per view, for posts with 1,000 or more views. Finds posts that land with the people who see them.
- `lift`: likes against the same author's median over their other saved posts. Needs 3 or more other posts. Finds a post that beat its author's normal, which removes the effect of audience size.
- `likes`, `views`: raw size. Mostly measures how big the account is.

## Tables

Times are Unix seconds.

- `posts`: `id`, `author`, `author_name`, `verified`, `text`, `text_cut` (1 when only the shortened text was seen), `lang`, `created_at`, `kind`, `thread_id`, `reply_to`, `quote_author`, `quote_text`, `links`, `media`, `bookmarked`, `first_seen`, `last_seen`, `replies`, `reposts`, `likes`, `bookmarks`, `views`
- `sightings`: `post_id`, `seen_at`, `surface`, `context`, `on_screen`, `reposted_by`, and the five counts at that moment
- `trends`: `seen_at`, `surface`, `rank`, `name`, `category`, `detail`
- `authors`: `handle`, `name`, `verified`, `followers`, `following`, `bio`, `updated_at`
- `posts_fts`: full-text index over post text

## Brief: what to post today

A brief answers "what should this account post today". It starts from the user's own posts. What is biggest on X is not the question.

1. `xport status`. If the last capture is old or nothing was saved today, say so and stop or widen `--since`.
2. Open with the user's account. Take their handle from the conversation or ask once. `xport author <handle>` gives followers, median likes and best likes. List their originals that beat their median (recipe below). Say which lines of [algorithm.md](algorithm.md) apply at their size, such as cold start under 50,000 followers.
3. Say what their history cannot show. One hit, or fewer than about 5 posts above the median, does not prove why a post worked. Report what the hit had and how many of their other posts had the same thing.
4. Read the Following tab only: `xport topics --since 24h --context Following` and `xport top --by lift --since 24h --kind post --context Following`. Those are accounts the user chose. For you and the top-posts page are mostly large accounts outside their field. Use another tab only when the user names it.
5. Take topics from `phrase:` rows. A `word:` row counts only when it is a name (a product, company or person) and you have read two of its posts and both are about that name.
6. Read the `top=` post and one more post for each topic with `xport search "<topic>"` before describing it.
7. Compare authors by `lift`, never by `speed`, `likes` or `views`. Where a post has two sightings 30 minutes or more apart, give its growth between them. Otherwise say growth was not measured.
8. Group what comes back into about 5 topics. A topic needs at least 2 posts from different authors, or a trend plus a post.
9. For each topic give: the topic in a few words, the post IDs and their numbers, what is new about it today, the post type that suits it (see [writing.md](writing.md)), and one question that gets the user's own angle.
10. Put the topic closest to the user's above-median posts first. Run the check below, show it as "Showing a report" says, and ask which one to write.

## Overview: the day as a newspaper

An overview answers "what happened in my feed today". It reports. It gives no posting advice. If the user wants that, run a brief.

1. `xport status`, as in the brief.
2. Use the whole capture, every tab: `xport today`, `xport topics --since 24h`, `xport trends --since 24h` and the day's largest posts (recipe below). `--since` filters on when a post was first seen, so it lets in old posts the user scrolled past today. A story's posts must have `created_at` inside the last 48 hours.
3. Read the posts behind each candidate story with `xport search` or `xport sql`. A story needs 2 posts from different authors, or a trend plus a post. Take stories from `phrase:` rows, trends and the top posts. A `word:` row follows the same rule as in the brief.
4. Write it as a front page:
   - A masthead line: the date, how many posts were captured, and the last capture time.
   - The lead story: the one with the most authors behind it. A headline and two or three sentences.
   - Sections by subject, named from the day's stories (for example AI, Tech, Politics, Sports, Culture). Show only sections that have a story. Each story is a headline and one or two sentences, then links to its posts.
   - "Also trending": one line listing trends that had no story.
5. A headline says what happened in plain words. No teasers and no questions.
6. Report what the posts say and who said it. A claim nobody has confirmed is written as a claim: "@handle says", never as fact. If `text_cut` is 1 for a story's main post, say the full text was not captured.
7. Keep it to 5 to 8 stories. Run the check below, then show it as "Showing a report" says.

## Showing a report

A brief or an overview is read at a glance. A long text reply fails that.

- When the host can show an HTML page, copy [../assets/daily.html](../assets/daily.html), fill it in and show it. The page is the report. An overview fills the front page, a brief fills "What to post", and both can share one page.
- Do not repeat the page in the reply. The reply holds one question or decision, and one line for any check that failed or was not run.
- Without an HTML viewer, write one line per story or topic: the headline, then its links.
- A story or topic gets a headline and at most two sentences with at most two numbers. Leave the rest in the database. The user can ask for a study of any item.
- A source is a link to the post, `https://x.com/<author>/status/<id>`, labeled with the handle. Never print a bare post ID.
- Mark a story "Unconfirmed" when it rests on a claim nobody has confirmed, and "Text cut off" when `text_cut` is 1 for its main post.

## Check before reporting

Brief and overview both end with this.

- Every claim cites a post ID or a line of a reference file.
- Run one `xport sql` over all cited IDs (recipe below) and report those numbers. They are the latest counts. `xport top --by lift` prints counts from the first sighting, which can be hours old.
- A statement about the ranking code must match a line in [algorithm.md](algorithm.md). If no line says it, cut it or label it as your own reasoning.

## Study: why a post or author did well

1. Pull the post (`xport thread <id>` or `xport search`) or the author (`xport author <handle>`).
2. Work out the ratios: replies, reposts and bookmarks per 100 likes, and likes per 100 views.
3. Name the post type and the action it mostly earned. High replies per like means it was answered; high reposts means it was passed on; high bookmarks means it was kept.
4. Compare with the author's normal (`lift`) so a big account's average post is not mistaken for a hit.
5. Tie it to [algorithm.md](algorithm.md): which weighted actions the post earned. Mark this part as inference, since counts are totals and the code ranks on predicted chances.
6. If `text_cut` is 1, say the full text was not captured.

## Recipes

```sh
# the user's originals that beat their own median (median comes from `xport author <handle>`)
xport sql "select id, likes, replies, reposts, bookmarks, views, media, datetime(created_at,'unixepoch','localtime') as posted, substr(text,1,120) as text from posts where author = '<handle>' and kind = 'post' and likes > <median> order by likes desc limit 10"

# latest counts for every post a report cites
xport sql "select id, author, likes, replies, reposts, bookmarks, views, text_cut from posts where id in ('<id>','<id>')"

# the day's largest posts, written in the last 48 hours (for the overview)
xport sql "select id, author, likes, replies, views, text_cut, substr(replace(text,char(10),' '),1,160) as text from posts where kind = 'post' and created_at >= unixepoch() - 172800 and first_seen >= unixepoch() - 86400 order by likes desc limit 30"

# posts that beat their author's normal in the last day
xport top --by lift --since 24h --kind post --limit 15

# what people answered most, per like
xport sql "select id, author, likes, replies, round(100.0*replies/likes,1) as replies_per_100_likes, substr(text,1,120) as text from posts where likes >= 200 and kind = 'post' and first_seen >= unixepoch() - 86400 order by 4 desc limit 15"

# what people kept most, per like
xport sql "select id, author, likes, bookmarks, round(100.0*bookmarks/likes,1) as bookmarks_per_100_likes, substr(text,1,120) as text from posts where likes >= 200 and first_seen >= unixepoch() - 86400 order by 4 desc limit 15"

# how one post grew between sightings
xport sql "select datetime(seen_at,'unixepoch','localtime') as seen, surface, likes, replies, reposts, views from sightings where post_id = '<id>' order by seen_at"

# posts seen on X's top-posts page
xport top --by likes --surface top_posts --since 7d
```
