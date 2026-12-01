# Voice: how a post should sound

This guide is built from what worked for other people. The user's own posts are left out of the measurement and are never the model for a draft.

Each line carries a tag for where it comes from:

- **[measured]**: a pattern in the table under "Measured patterns". `scripts/tune.py` writes that table. The line names the pattern it rests on.
- **[read]**: a read of the best and worst posts in the Following tab, ranked by weighted actions per view. Not tested. Use it for tone, not as a rule.
- **[code]** and **[official]**: the ranking code and X's pages, as in [writing.md](writing.md).

Limits. The capture is one person's feed. A pattern shows what went with more actions, not what caused them. Shares and quotes are not captured.

## Write from real posts first

Rules about good posts produce drafts that read as machine-written. On 2026-11-30 the user rejected 9 drafts from this skill as "AI slop" and accepted 1. Those verdicts are the answer key. Each post the user rejects or accepts is saved, and a judge counts only while it can tell the rejected posts from real ones. So the order is: examples, then drafts, then the blind sheet. The rules below only break ties.

1. `python3 scripts/human.py examples` prints recent real posts that did well. Read them. Write the draft the way those people write: one thought, said the way it would be said out loud. Never reuse their wording.
2. `python3 scripts/human.py check < draft` flags habits that fewer than 15% of real posts share. Fix each flag. A clean check proves nothing by itself: one rejected draft passed it.
3. Run the blind sheet. `python3 scripts/human.py sheet < drafts` prints the drafts shuffled among 30 real posts and every post the user has rejected or accepted. Several drafts can share a sheet, separated by a line holding only `---`, but only when they are on different subjects. Versions of the same post each get their own sheet. On 2026-12-01 eight versions of one post shared a sheet. The judge spotted them as rewrites of each other and scored them 30 to 75. On separate sheets the two best each scored 15 and passed. Give only that text to a judge with no other context: a subagent or delegate. Save its reply, then run `python3 scripts/human.py score < reply`.
4. `score` checks the judge first. JUDGE NOT VALID means this judge cannot see what the user sees. Use another model. Never act on an invalid judge's opinion of a draft.
5. A draft passes when it scores like the real posts on the same sheet and below every rejected post. On FAIL, go back to the examples and write new drafts. Do not patch old ones. Stop after 3 rounds.
6. If nothing passes, or no valid judge is available, hand over the best-scoring post and say plainly that it did not pass or was not tested.
7. When the user rejects or accepts a post, save the verdict in their words: `python3 scripts/human.py label rejected --said "<their words>" < post`. Use `accepted` for a post they take.

What the first check found, 2026-11-30, on the user's 10 verdicts with 30 real posts per sheet. Rerun it when the judge model changes.

- Claude Opus 5.5 scored a rejected post above a real one in 95%, 97% and 97% of pairs on three sheets. Valid.
- GPT-6.2 Sol: 79%. DeepSeek v4.1 flash: 51%, a coin flip. Not valid. Earlier drafts were handed over on a DeepSeek pass, which is why the user got slop.
- Scores drift between runs. The same rejected posts scored 70 to 92 on one sheet and 50 to 90 on the next. `score` compares each draft with the real and rejected posts on its own sheet, never with a fixed number.
- The valid judge is stricter than the user. The one post the user accepted scored in the same range as the rejected ones.
- No draft has passed yet. Real posts scored a median of 10 to 15. Fourteen test drafts written in rougher forms scored 30 to 65. Ten drafts another model (DeepSeek) wrote from the same notes scored 65 to 85. Until a draft passes, say so with every post handed over.

What the judge sees, in its own words. On the rejected drafts: "tidy", "neat", "clean", "polished", "constructed punchline", "complete, explanatory sentence". On real posts: "rambling", "starts mid-thought", "needs image context", "specific personal detail", "messy". The drafts are finished. Each is a complete remark about the day's news that explains itself. Real posts are rougher and lean on things outside the text.

A trained writer did pass. On 2026-11-30 the same judge scored tweets from `poseljacob/Inkling-2-Mini-tweet-v5`, a small model trained on 619 real tweets, from that project's published outputs. Ten single tries: median 22, 5 of 10 passed. Ten best-of-8 picks: median 20, all 10 passed. Opus 5.5 writing from the same notes: 85 on all 10. Real posts on that sheet: median 15. Its notes came from real people's tweets. It has not yet been tested on notes written from the capture. The model runs only on Tinker and needs a Tinker API key.

An outside test agrees. [outside: https://huggingface.co/poseljacob/Inkling-2-Mini-tweet-v5/raw/main/METHODOLOGY.md, read 2026-11-30] A detector trained on 619 real posts caught a frontier model 96.8% of the time when it was told to sound casual. That model over-corrected: 97% of its posts started lowercase against 17.6% of real ones. A small model trained on the real posts scored far more human than the frontier model writing from the same notes. Asking a general model to sound human did not work there either.

How real posts are written, from `human.py profile` on 259 posts (2026-11-30). Rerun it for current figures.

- 51% end with no punctuation at all.
- 49% are one sentence. The median post is 17 words.
- 15% end every sentence with a period.
- 8% contain a list of three.
- 5% have three or more sentences of matching length.

## The default post

When the user asks for a post and names no type, write this.

1. **Say one specific thing a person would say out loud about it.** A reaction, a complaint, a wish or an observation. Not a summary of the news with a lesson attached. Open on it flat: no question, no warm-up, no "thread" or "hot take" label. [read]
2. **Name the real thing.** The post has at least one named person, product or number from the capture. If any account could have posted it about any week, it is not done. [read]
3. **Let the thought set the length.** One line is fine. Use more lines when the thought has more parts, with a blank line between. Never add a line to reach a count. [measured: 3 or more lines, replies up]
4. **Talk to the reader as "you" when it fits.** [measured: says "you", replies up and weighted total up]
5. **Stay at 200 characters or fewer.** [measured: 201 to 280 characters, weighted total down]
6. **No link, no @mention, no media.** [measured: a link, an @mention and media each take the weighted total down]
7. **Stop when the point is made.** No closing line that sums up or names the lesson. No closing question. A question buys replies and costs likes and reposts. [measured: a question, replies up, likes down, reposts down]

The measured patterns describe posts that worked. They are not a template. A draft that satisfies every pattern and sounds written by a machine is a failed draft.

## Machine tells

A post with any of these gets rewritten before it is handed over. First seen 2026-11-30, in a draft this skill produced and the user rejected as machine-written.

- **A closer that names the lesson.** "That's the problem." "And that's the point." "Let that sink in."
- **A setup line, then a reveal.** Lines built to deliver a punchline.
- **A group of three.** "Your email, your photos and your work."
- **Lines of matching length and shape.** Four tidy sentences in a row.
- **A figurative verb or an abstract noun doing the work.** "Showed how fast it freezes." Say what happened to whom.
- **A view from nowhere.** Commentary on the news with no person in it. The best posts in the capture have someone reacting: "I wish grok bot could code", "hi @YouTube please stop".
- **Nothing named.** No person, product or number.
- **Too finished.** A complete, balanced sentence that sets up its own context and lands cleanly. Real posts start mid-thought, lean on a picture or a quoted post, and leave things out.
- **Forced lowercase.** 16% of real posts start lowercase (`human.py profile`, 2026-11-30). 6 of the 9 rejected drafts did. Lowercase is not a way to sound human.

- **The ironic pairing.** Two news items set side by side for a wry remark: "X posting Y the same day Z", "turns out X was Y the whole time", "nothing makes me want to X quite like Y", "tells you everything about", "is a bold thing to post". On 2026-11-30 the user rejected a batch of 7 drafts, all built this way, as "AI slop".
- **A take nobody holds.** Clever commentary on other people's posts, with no opinion, stake or experience of the writer's own behind it.

These are examples, not a checklist that makes a draft pass.

A rule above stands only while the pattern it names is active or provisional in the table. When a pattern is retired or drops out of the table, rewrite or remove the rule that names it.

"Weighted total" is likes, replies and reposts per view, each multiplied by its weight in the ranking code (0.708, 5 and 1). [code] It is a way to compare past posts. It is not a score for a draft.

## Measured patterns

How to read the table:

- **active**: confirmed twice or more on posts that arrived after the pattern was fixed. Treat as a rule.
- **provisional**: holds on all posts to date, with fewer than two such confirmations. Use it and say it is provisional if asked.
- A pattern that fails two forward tests in a row is retired and leaves the table.

<!-- tune:start (written by scripts/tune.py; do not edit by hand) -->

Last run: 2026-11-30 17:46. 340 posts by other authors, 208 of them new since the run before.
Forward tests this run: 6 confirmed, 0 reversed, 8 flat, 0 with too few posts.

Numbers are medians per 1,000 views: posts with the choice, then posts without it.

| Choice | Reader action | With | Without | Direction | Status | Forward tests |
|---|---|---|---|---|---|---|
| 201 to 280 characters | weighted total | 17.46 | 22.85 | down | provisional | 0 passed, 0 failed |
| 3 or more lines | weighted total | 22.84 | 22.07 | up | provisional | 0 passed, 0 failed |
| a link | weighted total | 17.76 | 22.85 | down | provisional | 0 passed, 0 failed |
| an @mention | weighted total | 19.08 | 22.84 | down | provisional | 0 passed, 0 failed |
| an emoji | weighted total | 30.81 | 21.8 | up | provisional | 0 passed, 0 failed |
| media | weighted total | 20.13 | 27.63 | down | provisional | 0 passed, 0 failed |
| says "you" | weighted total | 25.9 | 21.53 | up | provisional | 0 passed, 0 failed |
| 3 or more lines | replies | 1.66 | 0.72 | up | provisional | 1 passed, 0 failed |
| a link | replies | 0.57 | 1.08 | down | provisional | 0 passed, 0 failed |
| a question | replies | 1.71 | 0.93 | up | provisional | 1 passed, 0 failed |
| media | replies | 0.92 | 1.16 | down | provisional | 1 passed, 0 failed |
| says "you" | replies | 1.48 | 0.9 | up | provisional | 0 passed, 0 failed |
| a question | likes | 14.58 | 17.72 | down | provisional | 0 passed, 0 failed |
| an @mention | likes | 10.66 | 17.8 | down | provisional | 0 passed, 0 failed |
| a link | reposts | 1.92 | 1.41 | up | provisional | 0 passed, 0 failed |
| a question | reposts | 0.67 | 1.58 | down | provisional | 0 passed, 0 failed |
| a word in capitals | reposts | 2.14 | 1.34 | up | provisional | 0 passed, 0 failed |
| an @mention | reposts | 0.87 | 1.56 | down | provisional | 0 passed, 0 failed |
| a number | bookmarks | 2.3 | 1.64 | up | provisional | 1 passed, 0 failed |
| an emoji | bookmarks | 1.96 | 1.87 | up | provisional | 0 passed, 0 failed |
| media | bookmarks | 2.54 | 1.17 | up | provisional | 1 passed, 0 failed |
| one line only | bookmarks | 1.37 | 2.13 | down | provisional | 0 passed, 0 failed |

Retired after 2 failed forward tests in a row: none.

<!-- tune:end -->

Bookmarks carry no weight in the ranking code. [code] A post built to be saved is still worth writing when the goal is a reference people keep.

## When to leave the default

- **The post is a how-to or a reference.** Add the image and the numbers. It gives up replies for bookmarks. [measured: media, bookmarks up and replies down]
- **The post is news and the source matters.** Keep the link. It gives up replies for reposts. [measured: a link, reposts up and replies down]
- **Replies are the only goal.** Ask one question about the subject and answer it yourself on the next line. [measured: a question, replies up] The answer-it-yourself part comes from one post: a five-word question followed by "I am." drew 12.3 replies per 1,000 views against a Following-tab median of 1.13 (read 2026-11-30). [read]

## How the best ones sound

[read, 2026-11-30: the 16 best of 91 Following-tab posts]

- They take a side in the first line. The reader knows the view before the second line.
- A short second line works when it adds a fact or an answer ("I am."). It fails when it only comments on the first line.
- They name the real thing: the product, the year, the part, the person. Not "a tool" or "recently".
- A wish or a complaint works in under ten words.
- A small scene works: put the reader in a situation, then deliver the turn in the last line.
- They read like one person talking to a friend. [official: "Write like you're talking to a good friend, not a lecture hall."]

## How the worst ones sound

[read, 2026-11-30: the 14 worst of the same 91]

- A caption for a chart, with no view of the writer's own.
- A title and a link, with nothing said about either.
- Brand copy: an offer, a product name and a call to buy.
- A question the writer does not answer.
- A first line that runs past 120 characters before the point arrives.

## What did not hold

These are common advice. As of 2026-11-30 the data did not support them, so do not state them as rules: a short first line, a short post, starting with "I", writing in lowercase, a number in the first line and video against photo. `scripts/tune.py` keeps testing the ones it measures. If one becomes provisional, it appears in the table.

## Before handing the post over

- It passed the blind sheet with a valid judge, or the reply says it did not.
- Read it aloud. A line you would not say to a friend gets rewritten.
- Cut the first line if the second line works as the opening.
- Every fact in it traces to a captured post or to what the user said in this conversation.
