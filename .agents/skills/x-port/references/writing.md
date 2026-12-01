# Writing a post for X

Each line carries a tag for where it comes from:

- **[code]**: the ranking code. Details in [algorithm.md](algorithm.md).
- **[official]**: X's help and rules pages. Details in [x-rules.md](x-rules.md) and [formats.md](formats.md).
- **[observed]**: X's own top-posts page (USA, last 24 hours, four sort orders, 43 posts, read 2026-11-29). One day of data: a check on the reasoning, not a rule.
- **[inference]**: reasoning from the lines above it. Say so when passing it on.

## Start from the reader action

A post is ranked by the chance that a viewer acts on it, times the weight of that action. Choose the action first, then the post that earns it.

| Action to earn | Weight [code] | What earns it [inference] |
|---|---|---|
| The reader sends it to someone (copied link 20, DM 5) | highest | It is useful to a specific other person: a how-to, a reference, a find, or words the sender wishes they had written |
| The reader replies (5; 20 from a mutual follow on an original post) | high | A question with real answers, a claim the reader can add to or dispute, a gap only their experience fills |
| The reader quotes it (5) | high | News or a claim the reader wants to put their own view on |
| The reader follows the author (4) | high | The post shows what the account is about and that more like it is coming |
| The reader reposts (1) or likes (0.708) | low | Agreement, recognition, a good line |
| The reader mutes, blocks, reports or taps "not interested" (-31 to -234) | large loss | A first line the body does not deliver, bait, repeats, or a subject the follower did not follow the account for |

Bookmarks have no weight [code]. The posts people bookmark most are how-tos and lists [observed], which are also the posts people forward [inference].

## Post types

| Type | Aims at | Shape | Know before using |
|---|---|---|---|
| Take | Reply, quote | One claim and the reason for it. Arguable and honestly held | Most-replied posts were direct questions or takes people argued with, at 21 replies per 100 likes [observed] |
| Question | Reply | One specific question the reader can answer in a line from their own experience | "Ask a question to spark replies" [official]. A question about the subject, never an instruction to reply |
| How-to or list | Share | Numbered steps or items, each one usable alone. An image of the result helps | Every most-bookmarked post had media, at 96 bookmarks per 100 likes [observed] |
| News and a view | Quote, repost | What happened in one line, then what the user thinks it means | "Reacting to, analyzing, or building on what's happening in the world" counts as original [official]. Most-quoted posts were news or announcements [observed] |
| First-hand story | Follow, reply | What the user did, what happened, what they would do now | This is the type that most clearly "reflects your own voice, perspective, or expertise" [official] |
| Short line | Like, repost | One sentence, often with media | Most-liked posts had a median of 78 characters and 0.6 replies per 100 likes [observed]. It earns the lightest positive action [code] |
| Quote post | Reply, quote | The user's view first, standing on its own without the quoted post | Links or posts shared without commentary are a named spam pattern, and compiling others' content without a new view is "aggregated" [official] |
| Reply | The author's attention and their readers | On the subject of the post. Adds a fact, an example or a counterpoint | Replies do not travel out-of-network and get no cold-start lift [code]. Reply impressions do not count toward rewards eligibility [official]. Off-topic promotional replies are a named spam pattern [official] |
| Thread | Share, follow | First post states the whole point and works alone. Each later post adds one thing | 4 or more posts are cut behind "Show this thread" [official]. One branch per conversation is kept in a feed [code]. Threads cannot be edited [official] |
| Longer post | Share, follow | The first two lines carry the point; the rest delivers it | Paid plans only [official]. The code has no term for length [code], so the extra length has to earn its own reading time [inference] |
| Poll | Reply | A question with 2 to 4 real choices, 25 characters each | The weight list has no poll-vote action [code]. Polls cannot be edited [official] |
| Article | Share, follow | Title that makes a specific claim, short paragraphs, subheadings | Paid plans only. X's guide is below [official] |

Video: opening or watching a video has a weight of zero [code]. A video post still earns through replies, shares and the other actions [inference].

## X's own craft guidance

From X's Articles guide, https://help.x.com/en/using-x/articles (10/12/2026) [official]. Written for Articles; it applies to any post longer than a line [inference].

- Before writing: "What do I want the reader to think, feel, or do after reading this? Who is this actually for?"
- Title: X's own pair is bad "Tips for Better Productivity in 2026", good "Why 95% of Productivity Advice Fails". The good one makes a specific claim.
- "Use short paragraphs (2-4 lines max)" and "Stick to one idea per paragraph."
- "Write like you're talking to a good friend, not a lecture hall."
- "Cut 20-30% of the word count" and "Remove filler phrases like 'very,' 'really,' or 'in order to'."
- "Don't just fade out." End on the point or on a question.
- "Reply to early readers. Engaging in the first wave of replies boosts visibility and signals momentum."
- "Pin new Articles to your profile. Especially during the first 24-72 hours."

From X's business pages, https://business.x.com/en/basics/organic-best-practices [official, undated, may be old]: "Keep your message concise", "Keep a conversational tone", "Avoid writing copy in all-caps", "Avoid images with heavy text", and captions for video with speech. That page also says to avoid hashtags, while the dated help page allows up to 2; follow the help page.

Formatting rules (sentence case, camel-case hashtags, line breaks, emoji) are in [formats.md](formats.md).

## Write

1. Use the view the user gave in this conversation. If they gave none, take the position the captured facts support best. Do not ask first.
2. State the one idea in a plain sentence, the reader it is for, and the action it should earn.
3. Pick the type from the table that aims at that action. With no type asked for, write the default post in [voice.md](voice.md).
4. Write the first line so it carries the point by itself. It is what the feed shows, and a first line the body does not deliver risks the negative actions [inference].
5. Write the rest in the user's plain words, one idea per paragraph.
6. Cut 20 to 30%. Drop filler, throat-clearing and any line that repeats another.
7. Fit it to the limits in [formats.md](formats.md) and count the characters, a link as 23.
8. Run the check below, then hand over one post.

## Rewrite

The goal is the same idea, built again from nothing, carrying the user's own view. X treats "changing a word or two" as not original [official].

1. Read the source post. Write its idea in one plain sentence that uses none of its wording.
2. Name the type it used and the action it earned, from its counts: replies, reposts and bookmarks per 100 likes, and likes per 100 views.
3. Get the user's own view or experience of that idea. Agreement, a counterpoint and a different example all work.
4. Put the source text away. Draft from the idea sentence and the user's view: a new first line, the user's own example, a different framing. The type can stay if it suits the idea.
5. Compare with the source. No sentence and no distinctive phrase survives. If the idea is the source author's own finding, data or story, the honest form is a quote post or a credit, not a rewrite.
6. Run the check below.

## Check

Report each line as pass or fail with the reference it comes from, then give the fixed draft.

1. One idea, and the first line states it.
2. The draft names the reader action it aims at, and the type fits that action.
3. No line tells readers to like, reply, repost, bookmark or follow [official].
4. Every fact, number and quote came from the user or a captured post. Unverified ones are flagged [official: Community Notes, misleading content].
5. The first line promises only what the body delivers [code: negative weights].
6. Original: the user's own view is in it, and it is not a near copy of another post or of the user's earlier post [official].
7. It is an original post when reach beyond followers is the goal, since replies and reposts stay in-network [code].
8. A thread's first post or a longer post's first two lines work alone [official, code].
9. Format: within the character limit, 2 hashtags or fewer in camel case, sentence case, line breaks, 4 media or fewer, alt text drafted for each image [official].
10. Links go where they say they go and come with commentary [official].

Posting notes to give with the drafts:

- Space posts out. A second post in the same feed request is worth about 60% of the first [code].
- For accounts with 50,000 followers or fewer, the first 2 hours matter most [code]. Post when the user can stay and answer the first replies [official].
- The subject should fit what followers followed the account for. Ask the user when unsure [inference from the negative weights].
