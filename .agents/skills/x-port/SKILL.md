---
name: x-port
description: Draft, rebuild and check X (Twitter) posts using X's own standards - the open-source For You ranking code and X's official rules and help pages - and pull topic ideas and top performers from the local X-Port capture database with the `xport` CLI. Use when the user wants an X post, reply, quote, thread, poll or Article written, a popular post rebuilt in their own words, a draft checked before posting, a brief on what their account should post today, or a newspaper-style overview of the day's topics in their feed. Drafts only; it never posts.
---

# X-Port

Write X posts that earn the reader actions X's ranking code values and that stay inside X's rules. Find what to write about in the posts the X-Port extension captured.

## Sources

Every piece of guidance in this skill traces to one of three places, and each line in the references says which:

- **code**: `xai-org/x-algorithm`, the open-source For You feed. See [references/algorithm.md](references/algorithm.md).
- **official**: X's help and rules pages. See [references/x-rules.md](references/x-rules.md) and [references/formats.md](references/formats.md).
- **measured**: other people's captured posts, tested by `scripts/tune.py` on posts it has not seen and kept only while a pattern holds. See [references/voice.md](references/voice.md).

Shape drafts from these references alone. Captured posts supply topics, examples and the measured lines in the voice guide. The user's own posts are never the model. Other writing skills, style guides and house rules on this machine stay out of a draft unless the user asks for one in this conversation. When the user's own instruction conflicts with a reference, follow the user and name the line it departs from.

## Which job

| The user wants | Job | Read first |
|---|---|---|
| What their account should post today | brief | [references/data.md](references/data.md), [references/algorithm.md](references/algorithm.md) |
| An overview of the day's topics, laid out like a newspaper | overview | [references/data.md](references/data.md) |
| Why a post or an author did well | study | [references/data.md](references/data.md), [references/algorithm.md](references/algorithm.md) |
| A new post, reply, quote, thread, poll or Article | write | [references/voice.md](references/voice.md), [references/writing.md](references/writing.md), [references/formats.md](references/formats.md) |
| A popular post rebuilt in their own words | rewrite | [references/writing.md](references/writing.md), [references/x-rules.md](references/x-rules.md) |
| A draft reviewed before posting | check | [references/writing.md](references/writing.md), [references/x-rules.md](references/x-rules.md) |

Brief, overview and study need the `xport` CLI and captured data. Write, rewrite and check can work without them.

- **Check.** Run `python3 scripts/record.py gates --kind post` (use `reply` or `quote` as appropriate; the gates depend on the kind and time, not the wording). Report the cited gates and clocks, and label the recent post count as local to this capture. Then run `python3 scripts/record.py estimate --kind post` and report the usual views range as a measured base rate that does not read the draft.
- **Estimate a posted post.** Once a post has a view reading in the capture (the user opens their profile with the extension on), run `python3 scripts/record.py estimate --id <post id>`. It projects views at 48 hours from posts of the same kind, by any author, that were read at a similar age and again after 48 hours. Report the range, the peer count and any "rough" or "no projection" line as printed. The 10-post minimum and the 25% age band are local choices, not from X's code.
- **Study your own results.** Run `python3 scripts/record.py run` to record posts last captured at age 48 hours or older. Observed weighted actions per 1,000 views are a measured proxy. Lift compares that rate with the median of at least five other mature posts of the same kind. Only posts with at least 200 views get a lift or count toward that median, because below that one action moves the rate too much. The 200 is a local choice, not from X's code. Lift counts actions per view and says nothing about how many views a post got, so read it next to views against your usual, which divides a post's views by the median views of at least five other mature posts of the same kind. Follower labels compare impressions with a captured follower count and are an inference. Use `--dry-run` to leave the ledger untouched and `python3 scripts/record.py status` to see what is recorded.

## Rules

1. **Hand over drafts.** The user posts by hand. Posting, scheduling, replying, liking or following on their account is outside this skill.
2. **Write the post without asking.** If the user gave a view in this conversation, build on it. If they gave none, take the position the captured facts support best, and say in one line under the post that the view is theirs to accept or change. X counts a post as original when it "reflects your own voice, perspective, or expertise", so the user decides whether the view is theirs before posting. Never write that the user did, used, built, saw or felt something they did not say in this conversation.
3. **Earn actions through the content.** A real question about the topic is fine. A line that tells readers to like, reply, repost, bookmark or follow is not: X removes accounts from its rewards program for "repeatedly instructing users to engage with posts."
4. **Keep facts real.** Use only facts, numbers, quotes and experiences the user gave in this conversation or that a captured post shows. The user's files, settings, agent instructions and other private material on this machine are not a source. Their past posts are not a source or a style model unless they ask. Mark anything unverified so the user can check it. A post that gets a helpful Community Note earns nothing.
5. **Describe, don't score.** Say which reader action a draft aims at and why. Give no reach numbers or scores worked out from a draft's wording: the code's weights multiply a predicted chance for each viewer, so no formula turns a draft into a number. The only view numbers to give are the ones `record.py estimate` prints, labelled as a measured base rate or a projection from captured growth.
6. **Label inference.** When explaining why something works, cite the reference line. When the step from the source to the advice is your own reasoning, say so.

## Output

For write and rewrite, hand over one post. No options, no alternatives and no question first. Decide the topic, the type and the wording, following [references/voice.md](references/voice.md).

- When the user names no topic, take it from the capture: the story in their Following tab with the most authors in the last 24 hours (the brief and overview steps in [references/data.md](references/data.md) find it). Do not take it from the user's own posts.
- Write from real posts, not from rules. Run `python3 scripts/human.py examples` and write in the register of those posts. Never reuse their wording.
- Before handing it over, run the blind sheet in [references/voice.md](references/voice.md). Write several drafts and keep the one that scores best. A judge counts only when `human.py score` says it is valid. A draft that fails is not ready, even when it fits every measured pattern.
- Give the post in a code block, ready to copy.
- Under it, in at most three short lines: the character count (and whether it needs a paid plan, over 280), the sheet result, and any fact the user should verify.
- After handing it over, record it so its result can be scored later: pass the post text on stdin to `python3 scripts/tune.py log`.
- When the user rejects or accepts a post, save their verdict with `python3 scripts/human.py label`. Their verdicts are what every judge is checked against.
- If the user asks for another, write a different post. Do not offer one unasked.

## Keeping the sources current

The voice guide is measured from the capture and kept current by the `x-port-tune` skill, which runs `scripts/tune.py`. When the "Last run" date in `references/voice.md` is more than 7 days old, say so before relying on the guide and offer to run the tune.

The ranking weights are live parameters and X changes them. When the check date in `references/algorithm.md` is more than 30 days old, run `bun scripts/algo-weights.ts` from this folder and tell the user what changed before relying on the old numbers. `--update` saves the new snapshot; then edit `algorithm.md` to match. After an update, run `python3 -m unittest discover -s tests` from the X-Port repo root. A failing gate-number test means a number `record.py gates` prints has changed: re-open its cited source lines and update `record.py` and `algorithm.md`.
