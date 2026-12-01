---
name: x-port-tune
description: Daily review for X-Port. Tests the x-port voice guide's patterns against posts captured since the last run, promotes or retires each pattern by fixed rules, scores the posts the x-port skill handed over and updates the voice guide to match. Use when the user wants to tune, revise or re-check the X voice patterns, review the day's capture for what worked or see how often the guide was right. Not for writing posts, briefs or overviews (use x-port).
---

# X-Port tune

Keep the x-port voice guide matched to what is working now. One run tests the guide against posts it has never seen, updates a ledger and changes the guide only where the evidence changed.

The work is done by `scripts/tune.py` in the sibling `x-port` skill (`../x-port/scripts/tune.py` from this folder). It writes the ledger to `~/Library/Application Support/X-Port/voice-ledger.json` and the table between the tune markers in `../x-port/references/voice.md`. Run `python3 ../x-port/scripts/tune.py --help` for how it decides.

## What "never miss" means here

No guide makes every post land. A run reports two numbers. The aim is for both to rise over weeks:

- **Patterns confirmed**: the share of guide patterns that held on posts captured after they were fixed.
- **Handed-over posts that hit**: posts the x-port skill wrote and the user posted that beat the account's own median views.

Say both plainly, including when they are low or when there is too little data to tell.

## Run

1. `xport status`. If the last capture is older than the last run (`tune.py status` lists runs), say there is nothing new and stop.
2. `python3 ../x-port/scripts/tune.py run`. On the very first run add `--exclude <the user's handle>`. The run forward-tests every pattern, refits on all posts, sets each status and rewrites the guide's table.
3. For each status change the run prints, edit the prose in `../x-port/references/voice.md`:
   - A pattern became **retired** or **unproven**: rewrite or remove every rule that names it, in "The default post" and "When to leave the default". If it was common advice, add it to "What did not hold".
   - A pattern became **provisional** or **active** and no rule uses it: add it where it changes what gets written. A pattern about an action the default post does not aim at belongs in "When to leave the default".
   - Two patterns now pull the default post in opposite directions: the one on the weighted total wins. Say what was traded.
4. `python3 ../x-port/scripts/tune.py read`. Read the best and worst posts. Update the two [read] sections of the guide only when today's posts show something the sections lack or contradict. Date the change.
5. If the read shows a trait in several of the best posts, absent from the worst, that the script does not measure, add it to `choices()` in `tune.py` and run `tune.py run --dry-run` to see it compile and count. Add at most one new choice per run. It enters like any other pattern and earns its place through forward tests.
6. Report, in this order: the two numbers, each status change with its with-and-without figures, any handed-over post scored today and the edits made to the guide. If nothing changed, say that in one line.
7. Run `python3 ../x-port/scripts/record.py run` and `python3 ../x-port/scripts/record.py rules`. Report their results and rule check summaries.

## Rules

- The script writes every number in the guide's table. Never type or adjust one by hand.
- A pattern's status comes from the ledger rules. Never promote, keep or retire one because it sounds right or because one post was striking.
- Do not change a threshold in `tune.py` to rescue or kill a pattern. A threshold changes only when the user agrees to it. The change then applies to every pattern.
- Other people's posts decide the patterns. The user's own posts are read only to score handed-over posts against the account's median.
- A run with fewer than 6 new posts on either side of a comparison records "too few" and changes nothing. Do not read meaning into it.
- Each added choice is another chance to find a pattern by luck. That is why new choices are limited to one per run and must pass forward tests.
