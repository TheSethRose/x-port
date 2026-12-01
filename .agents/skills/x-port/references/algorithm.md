# What the For You ranking code rewards

Source: `github.com/xai-org/x-algorithm`, commit `52d4598` (2026-11-25). Checked 2026-11-29.

Values are the defaults in the code. X can change them at runtime without a commit. File paths below are in that repo.

## How a post is ranked

1. Posts are gathered from accounts the viewer follows (in-network) and from the rest of X (out-of-network). `README.md:78-96`
2. Filters drop some of them.
3. A model predicts the chance that this viewer takes each action on each post.
4. The score is the sum of each chance times its weight. `home-mixer/params/param.rs:437-613`
5. Visibility rules run last and can remove a post whatever it scored. `README.md:344-347`

The weights multiply predicted chances for one viewer. They are not trades between counts. The code's own comment calls "one report cancels 468 likes" incorrect. `param.rs:441-451`

## Action weights

`home-mixer/params/param.rs:466-595`

| Predicted action | Weight |
|---|---|
| Share by copied link | 20 |
| Reply, when the post is an original by an author the viewer follows and who follows them back | 20 (5 + 15) |
| Reply | 5 |
| Quote | 5 |
| Share by DM | 5 |
| Follow the author | 4 |
| Share (other) | 2.118 |
| Repost | 1 |
| Like | 0.708 |
| Time spent after a click | 0.385 |
| Click into the post | 0.274 |
| Open a link | 0.2 |
| Dwell on the post | 0.05 |
| Expand a photo | 0.05 |
| Click the quoted post | 0.05 |
| Scroll past without dwelling | -0.02 |
| Block the author | -31.2 |
| Not interested | -53.07 |
| Mute the author | -58.8 |
| Report | -234 |

Weights of zero: video open, video quality view, post-video, profile click, Grok analyze. There is no bookmark weight.

Two copies exist. The reranking service keeps its own defaults at the top of `vm-ranker/params.rs` under the same runtime keys, and a few differ: like 0.5, click 0.3, share 2.0, video open 0.07, not interested -47.52. The README names the `home-mixer` file as the weights (`README.md:368`), so the table uses it. The order of the actions is the same in both, and the live values are set at runtime either way.

The mutual-follow reply boost applies only to original posts: `!is_reply && !is_retweet && is_mutual_follow_author`. `xai-value-model/inputs.rs:20-22`, `weights.rs:127-131`

## Mechanics that change how to post

**Cold start for small accounts.** One post per feed request is lifted to about position 15 when all of these hold: it is an original post (not a reply or repost), the author has 50,000 followers or fewer, the post is 2 hours old or less, and it has fewer than 200 home impressions. When more than one post qualifies, the choice leans on likes per home view. `home-mixer/scorers/author_cold_start.rs:188-192,294-306`, `param.rs:718-748`

**Repeat-author decay.** Within one feed request, an author's second post is multiplied by 0.625, the third by 0.4375, the fourth by about 0.34, falling to a floor of 0.25. `vm-ranker/params.rs:199-215`, `xai-value-model/scoring.rs:304-306`

**Replies and reposts stay in-network.** Out-of-network replies and reposts are dropped by a filter, not just discounted. A reply whose parent posts failed to load is dropped too. `home-mixer/filters/oon_retweet_reply_filter.rs:18-27`

**One branch per conversation.** When several posts from one conversation qualify, only the highest-scoring one is kept. `home-mixer/filters/dedup_conversation_filter.rs:16-35`

**Out-of-network discount.** A post shown to someone who does not follow the author is multiplied by 0.75. `vm-ranker/params.rs:242-245`

**48-hour life.** Posts older than 48 hours are filtered out of For You. `home-mixer/params/config.rs:41`

**Per-author store limits.** The in-network store keeps 50 originals, 30 replies and 100 video posts per author. `thunder/config.rs:5-7`

**Viewer-side filters.** A post is dropped for a viewer who muted a word in it, who blocked or muted the author, or who already saw it. `home-mixer/filters/`

**What the model sees.** Hashed post and author IDs, the post's age and engagement count buckets, whether the viewer and author follow each other, and the viewer's own history of actions. Raw text is not a direct input. `phoenix/README.md:182-190`, `phoenix/xrex/data/recsys/feature_config.py:8-20,43-46`

## Gates and clocks

- For You drops out-of-network reposts and defaults to dropping out-of-network replies. `home-mixer/filters/oon_retweet_reply_filter.rs:15-28`, `home-mixer/params/param.rs:73-78`
- The new-post lift excludes replies and reposts. Among its checks are at most 50,000 known followers, fewer than 200 known home impressions, and an age of at most 2 hours. The checks allow quote posts. `home-mixer/scorers/author_cold_start.rs:188-193,292-307`, `home-mixer/params/param.rs:718-723,736-747`
- The mutual-follow reply weight boost applies when the author and viewer follow each other and the candidate has no reply parent or reposted ID. Quote posts can qualify. `xai-value-model/weights.rs:127-134`, `xai-value-model/inputs.rs:19-22`
- In one viewer request, the k-th candidate by an author in ranking order gets the multiplier `0.25 + (1 - 0.25) × 0.5^(k - 1)`, starting at k = 1. This sets no minutes-based spacing rule. The gate report counts your posts from the previous 48 hours in the local capture. `vm-ranker/params.rs:199-216`, `xai-value-model/scoring.rs:304-324,366-386`, `home-mixer/params/config.rs:41`, `home-mixer/filters/age_filter.rs:23-29`
- For You filters candidates older than 48 hours by their own ID. The gate report shows that deadline and, where applicable, the 2-hour lift deadline in local time. `home-mixer/params/config.rs:41`, `home-mixer/filters/age_filter.rs:23-29`, `home-mixer/candidate_pipeline/phoenix_candidate_pipeline.rs:446`, `home-mixer/params/param.rs:742-747`
- A post needs a like event to enter the main Phoenix home retrieval index. A post that has never had a like cannot reach viewers through that path. `phoenix-rankall-strato/columns/favoriteEventProcessor.strato:117-153`, `phoenix-rankall-strato/columns/phoenix_rank_all/phoenixRankAllCandidateProcessor.strato:575-596`, `phoenix/xrex/data/retrieval_dataset.py:292-295,325-326`
- The home retrieval index window is 24 hours from creation. The like-triggered indexing code separately stops accepting candidates at 49 hours of post age. The gate report shows both clocks. `phoenix-rankall/src/config/mod.rs:198-203`, `phoenix-rankall/src/store/base.rs:452-467`, `phoenix/xrex/data/retrieval_dataset.py:292-295,325-326`, `phoenix-rankall-strato/lib/eventProcessing.strato:28-39,42-69`
- If visibility filtering flags the quoted post for removal, For You drops the quote. `home-mixer/candidate_hydrators/vf_candidate_hydrator.rs:114-127,155-160`, `home-mixer/filters/ancillary_vf_filter.rs:13-17`

## Not in the code

Each was searched for in `home-mixer`, `vm-ranker`, `xai-value-model` and `phoenix` and not found:

- A penalty for links. Link opens and clicks carry positive weights.
- Any weight for hashtags.
- A boost for Premium or verified authors in feed ranking.
- A term for post length or longer posts.
- A term for the hour the author posts. Only the viewer's local hour is a model feature.
- A general recency decay in scoring. Age acts through the 48-hour cut, the 2-hour cold-start window and the model's age bucket.

The repo says some spam and safety rules are not published (`README.md:317-320`), so "not in the code" means not in the public code.

## Reading this for a draft

These lines are inference from the code above, not statements in it.

- The heaviest positive actions are sharing a link to the post, replying and quoting. A like is the lightest. A draft built to be sent to someone or answered aims higher than one built to be agreed with.
- A reply from someone who follows the author and is followed back counts four times a normal reply, and only on original posts. Posts that the author's mutual follows want to answer are the strongest case.
- Negative weights are 40 to 300 times the size of a like. A hook that misleads, a topic the audience did not follow the author for, or the same post again risks "not interested" and mute, which cost far more than a flat post.
- Reach beyond followers comes from original posts. Replies and reposts do not travel out-of-network, and cold start lifts originals only.
- For an account under 50,000 followers, the first 2 hours and the first 200 home views decide whether cold start helps, and early likes per view steer it.
- Several posts close together compete with each other in a follower's feed. The second is worth about 60% of the first.
- Since the model does not read raw text, no keyword, hashtag or phrasing trick reaches the ranking directly. Text matters through what readers do after reading it.

## Refresh

`bun scripts/algo-weights.ts` re-reads the two parameter files from GitHub and prints every tracked value that differs from `scripts/weights.json`.
