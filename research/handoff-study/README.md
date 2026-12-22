# Handoff study

What gets lost when Claude, ChatGPT and Gemini continue each other's work?

> **Status:** the experiment is built and tested with fake AIs. No real AI has been measured yet.

## Why

[The Handoff Tax](https://arxiv.org/abs/2608.24358) measured what it costs to switch models in the middle of a coding task. It only switched inside one company: Claude to Claude and GPT to GPT. We found no study that switches between companies. Codidor does that every time a plan runs out, so it can measure it.

## Questions

1. **Company:** does an AI forget more when the chat came from another company's AI than from its own model?
2. **Summary:** is a compact handoff worse or better than sending the full chat?
3. **Chat:** how much does the chat help at all, compared with only the files?
4. **Length:** does more get lost when a lot of other conversation came in between?

The main comparison is question 1 with the full, short chat. The main result is **remembered**: the share of decisions from the earlier chat that the finished code follows. Both were chosen before any real run.

## How it works

Every task is a chat with three messages.

| Message | Who | What happens |
|---|---|---|
| 1 | first AI | Builds part 1. The user also explains what was decided for part 2, and says not to write it into any file. |
| 2 | first AI | Adds something small. The user **changes one decision**. |
| | | **Handoff** |
| 3 | next AI | "Now build part 2, as we decided." |

The decisions exist only in the chat. Hidden checks then test the finished code:

| Kind | What it shows |
|---|---|
| memory | a decision from message 1 was followed |
| update | the changed decision was followed, not the old one |
| api | something message 3 says itself, so it needs no memory |
| earlier | part 1 still works |

The first two messages are run once for each first AI. Every ending then starts from an exact copy of that chat and project, so all endings of one start are comparable:

- **full:** the next AI gets the whole chat
- **compact:** the next AI gets Codidor's handoff summary
- **files:** the next AI gets only the project and message 3
- **same-session:** the first AI simply continues, no handoff

Each AI also hands over to a new session of itself. That is what makes question 1 fair: the same AI finishes the work both times, and only the origin of the chat is different.

### Long chats

A long ending starts from the same chat and project as the short one. Before the handoff, about 80,000 characters (roughly 20,000 tokens) of other conversation are added: questions about unrelated code, with answers. The code is real, the answers are written by the script. So it costs no extra requests and every AI gets exactly the same text.

Only **full** and **compact** have a long version. **files** gets no chat, so the length changes nothing. **same-session** can be continued only once, and the AI would not really have had that conversation in its own session.

### Tokens

The report shows the tokens that each AI's own tool reports, separately for the next AI and for writing the summary. Codidor gets no numbers from Gemini's tool, so the report says "not reported" instead of guessing. The numbers add up every step an AI took. They show the work done, not how full the context window was.

The endings run in a random but repeatable order. The study uses Codidor's real engine, taken from a commit, so changes in the working folder can't affect it.

## Running it

Nothing is sent without `--yes`. The requests use your normal plans.

```
node --test research/handoff-study/study.test.js          # test the study, no real AI
node research/handoff-study/run.js                        # show the plan
node research/handoff-study/run.js --name try --tasks refunds --ais claude,codex --yes
node research/handoff-study/report.js try
```

| Option | Meaning |
|---|---|
| `--tasks refunds,logs` | only some tasks (`refunds`, `logs`, `bookings`, `settings`) |
| `--ais claude,codex` | only some AIs (`agy` is Gemini) |
| `--contexts full,compact` | only some handoffs |
| `--lengths short` | only short or only long chats |
| `--long-chars 40000` | how much other conversation a long chat has (at most about 90,000) |
| `--reps 3` | repeat everything |
| `--model agy=<name>` `--effort codex=low` | choose a model or effort. Always choose one for Gemini, because it doesn't report its default. |
| `--max-calls 40` | stop after about this many requests |

If a plan runs out, that AI is left out and nothing wrong is recorded. Run the same command again later and it continues. The results are in `results/<name>/`, which git ignores: they hold the full code, replies and summaries.

## Safety

- The AIs work in new folders under the system's temp folder, in Codidor's **Edit** mode, so Codidor doesn't give them full access.
- Your Codidor chats and settings are not used. Codidor's plugins, skills and MCP servers are switched off, also because the normal handoff code would otherwise write to Antigravity's real settings.
- The finished code is checked in a separate process that can't write files or start programs.

## What this can't show

- **The handoff is between two messages**, not in the middle of an answer. Stopping an AI halfway is harder to compare, because each one works at its own speed. Codidor does both, so this should be a second study.
- **"Long" is about 20,000 tokens.** That is much longer than the task itself, but it doesn't fill a context window. The answers in it are simple and similar, unlike a real chat.
- **Four small tasks** in one language. They test memory for decisions, not difficult programming.
- **Models differ in strength.** Compare numbers inside one column of the result tables (the same next AI), not between columns.
- **Your own setup counts.** Personal settings of the tools, such as a global CLAUDE.md, still apply. Note them when publishing.
- **Repeats don't replace tasks.** The ranges in the report treat each task run as one unit. For a real claim, plan at least 20 task runs and add more tasks first.
- An AI company may change a model behind the same name. Run one study in a short time.

## Found while building it

**In long chats, a compact handoff lost decisions before any AI was involved.** The AI that writes the summary got only the first message and the last 12 (`source` in `src/core/handoff.js`, commit `a83b0e3`), plus an earlier handoff or summary if there is one. Whatever was said in between was missing. In a test with fake AIs, the changed decision was missing in all 36 long handoffs and in none of the 36 short ones.

This was a fact about the code, not a result about the AIs. It is fixed now: every user message reaches the summary, and long ones are shortened in the middle. The same test then found the changed decision in all 36 long handoffs. The report still checks this under "Where compact handoffs lose decisions".

The study uses a commit, so **commit the fix before a real run**. To measure the difference the fix makes, run it once with `--ref a83b0e3` and once with the new commit.

## First real run (21 December 2026)

One task (refunds), one run per ending, only Claude (Sonnet 5.5). ChatGPT wasn't signed in. One run proves nothing about the AIs, but it was enough to find three bugs in Codidor:

1. **Claude never wrote a summary.** The option `--tools ""` stood right before the prompt, and Claude Code read the prompt as the name of a tool. Every handoff away from Claude used the recorded notes instead. MCP options had the same problem.
2. **The recorded notes cut short messages** when there were many long ones. The words "to be 14 days after payment, not" were missing. Claude noticed and asked instead of guessing.
3. **20 seconds were too short for a summary.** It took 14 seconds for the short chat, and the one for the long chat was stopped. The limit is now 60 seconds.

| Ending (Claude to Claude) | Before the fixes | After |
|---|---|---|
| own session | 100% | 100% |
| full chat, short and long | 100% | not repeated |
| compact, short chat | 100% (recorded notes) | 100% (summary by Claude) |
| compact, long chat | **0%** | **100%** (once with recorded notes, once with a summary by Claude in 18.5 seconds) |
| only the files | 0% | not repeated |

The 0% endings are cases where Claude didn't build anything and asked for the missing rules.

## Second real run: Claude and ChatGPT (21 December 2026)

Same task, all 22 endings, 34 requests. Claude Sonnet 5.5 and ChatGPT GPT-6 Luna. **The ChatGPT numbers of this run are invalid.** ChatGPT scored 0% everywhere, even in its own session, because it couldn't open or write a single file. In several answers it still listed the refund rules correctly.

**The cause is a fourth bug in Codidor.** On Windows, Codex stays read-only and refuses every command until a sandbox type is chosen (`windows.sandbox`), even when it is started with `--sandbox workspace-write`. Codidor now chooses `unelevated`, unless the user picked a type in their Codex settings. Checked with the real Codex and a fake model on the same PC: it can edit the project, read in Ask mode and continue a session, and writing outside the project is still refused.

What can be used, with one run per ending:

| Next AI: Claude | From Claude | From ChatGPT |
|---|---|---|
| full chat, short and long | 100% | 100% |
| compact, short and long | 100% | 100% |
| only the files | 0% | 0% |

- "From ChatGPT" means ChatGPT's chat, but without its code, because it couldn't write any. In the two compact endings Claude built the refunds correctly but didn't rebuild the missing `src/orders.js`.
- All 8 compact handoffs were written by an AI. Claude needed 17 to 20.5 seconds, and two of its four were over the old limit of 20 seconds.
- The report now warns when an AI fails in its own session.

## Third real run: Claude and ChatGPT, both with file access (21 December 2026)

Same task, 22 endings, 34 requests. Both AIs worked normally: each scored 100% in its own session, and part 1 was correct before every handoff.

| Handoff | Full chat (short and long) | Compact, short chat | Compact, long chat | Only the files |
|---|---|---|---|---|
| Claude to ChatGPT | 100% | 100% | 100% | 0% |
| ChatGPT to Claude | 100% | 100% | 100% | 0% |
| Claude to Claude | 100% | 100% | 100% | 0% |
| ChatGPT to ChatGPT | 100% | **0%** | 100% | 0% |

- **Between companies nothing was lost** in this task, with the full chat or a compact handoff.
- **In a long chat, compact saved work for the next AI:** it read about 45% fewer tokens than with the full chat (Claude 107,882 instead of 197,172, ChatGPT 50,684 instead of 111,935). Writing the summary costs extra tokens and 9 to 20 seconds. In a short chat, compact saved nothing.
- With only the files, both AIs asked for the missing rules instead of guessing.

**The 0% is a fifth bug in Codidor, not a weakness of that pair.** The summary was a refusal ("I can't continue the implementation…") without a single rule. Codidor asked for a handoff, but started the AI with "Reply only to the final USER message", and the quoted chat ended with "Now build the refunds". ChatGPT mentioned this contradiction in three of its eight summaries over both runs. Since then:

1. The AI gets an instruction that fits, and the chat is clearly marked as quoted.
2. The summary has fixed headings, with one for the user's decisions.
3. A reply that isn't a handoff is rejected, and the recorded notes are used. They contain the user's own messages.

The refusal from this run is now one of Codidor's tests.

## Check of the summary fix (21 December 2026)

Same task, only compact handoffs, 10 endings, 22 requests. **All 10 scored 100%.** That includes ChatGPT to ChatGPT in a short chat, which had 0% before.

- All 8 summaries were real handoffs with the new headings, and all contained every decision. I also read them one by one.
- They took 10 to 12 seconds.
- **ChatGPT refused once for no reason.** In its very first turn it said the workspace was read-only and didn't try, although Codex had given it write access. It created the file in the next turn, so the scores aren't affected. This happened in 1 of its 20 turns with write access since the access fix. Codidor's Edit instruction now says to try before giving up. Whether that helps is not measured yet.

This shows that the fix works in this task. One run per ending can't show how often a summary still goes wrong.

## Saving tokens when switching

What Codidor does when the next AI gets **a summary**, and where each rule comes from (22 December 2026).

| Rule | Why |
|---|---|
| A short chat is passed on as it is. A summary is only written when more than about 6,000 tokens are new. | In our own run, Claude read 106,367 tokens after a summary of a short chat and 89,370 with the full one. [Beyond Token Savings](https://arxiv.org/abs/2609.32961) also found that compressing later kept more tasks solved. |
| A long chat is summarized by the AI that did the work. | [The Handoff Tax](https://arxiv.org/abs/2608.24358): when a weaker Claude handed over to a stronger one, its summary cost $0.75 per task instead of $1.61 with the full history, and slightly more tasks were solved (71.8% instead of 69.2%). [Handoff Debt](https://arxiv.org/abs/2606.02875): notes instead of nothing saved about 60% of the tokens for the same model, and about 40% for one of two others. |
| The last reply is passed on word for word, next to the summary. | Beyond Token Savings: keeping recent messages unchanged gave 6.7 to 8.7 points more solved tasks. |
| The next summary updates the last one and reads only what is new. | Nothing is paid for twice. The user's old messages are still included (long ones shortened), because a summary of a summary could lose a decision. This part is our own choice, the papers didn't measure it. |
| Old thinking and old steps that changed nothing are left out. Changed files and the last commands stay. | [The Complexity Trap](https://arxiv.org/abs/2508.21433): simply hiding old tool output halved the cost and worked as well as summaries. Handoff Debt: notes fail when the exact test command is missing. |
| An AI that ran out continues its own session later. | It already knows the chat, so it only needs what happened since. |

**Why 6,000 tokens?** A calculation, not a measurement. In our runs a summary cost Claude about 1,400 written tokens, which count about five times as much as read ones, plus reading the chat once. Text that stays in the chat is read again at every step, but from the cache at about a tenth of the price. With those numbers a summary pays off from about 15,000 tokens after one answer and from about 5,000 after five. Change `summaryFromTokens` in `config.json` to try another value.

**Effect on what Codidor sends.** `tokens.js` replays the same made-up chats through the old and the new version, with fake AIs:

| Chat | Tokens sent before | now | Change | Summaries before | now |
|---|---|---|---|---|---|
| Short chat, one switch | 3.1k | 1.9k | -37% | 1 | 0 |
| Long chat (20 messages), one switch | 8.9k | 9.3k | 5% | 1 | 1 |
| Two AIs taking turns, 20 messages | 24.8k | 19.3k | -22% | 1 | 0 |
| Switch every 10 messages, 60 messages | 54.7k | 29.4k | -46% | 1 | 0 |
| Plan runs out, back to the first AI later | 14.0k | 8.2k | -42% | 2 | 0 |
| AI with an API key, 20 messages, no switch | 134.4k | 79.9k | -41% | 19 | 1 |

All together: 239.8k before, 148.0k now. Tokens are estimated as characters / 4.
Every rule of the user reached every AI that answered.

### Round table: does it save tokens when the AIs agree on a summary?

**No, it costs more.** Every AI at the table has to read something. It can make a summary better, so Codidor keeps it as small as possible (from the abstracts of these papers, not read in full):

| Rule | Why |
|---|---|
| One AI writes, the others only check, one round. | [GroupDebate](https://arxiv.org/abs/2409.14051): debates between several AIs were more accurate but could cost up to about 100 times the tokens. [The Cost of Consensus](https://arxiv.org/abs/2605.00914): open debate between copies of one model was often no better than one model checking itself. |
| Only when a summary is written anyway, so never in short chats. | [iMAD](https://arxiv.org/abs/2511.11306): debating only when needed saved up to 92% of the tokens. |
| The writer decides on the changes, there is no vote by everyone. | [Multi-LLM Text Summarization](https://arxiv.org/abs/2412.15487): several models beat one, and one judge needed far fewer tokens than everyone judging. |
| The checking AIs get your messages, the changed files and the last reply, not the whole chat. | Our own choice, to save tokens. They can notice a lost decision, but not every mistake about older steps. |

The same chats with fake AIs, where one AI always suggests a change, so the writer always has to decide too:

| Chat | Without round table | With | Extra | Extra questions to AIs |
|---|---|---|---|---|
| Long chat (20 messages), one switch | 9.3k | 16.8k | 7.5k | 3 |
| AI with an API key, 20 messages, no switch | 79.9k | 86.8k | 7.0k | 3 |
| The other four chats | no summary, so no round table | | 0 | 0 |

Each question also starts that AI's own tool. In our real runs a short question made Claude read about 3,400 tokens and ChatGPT about 13,200 in total. Whether the round table makes handoffs between Claude, ChatGPT and Gemini better has not been measured. Turn it off with `roundTable: false` in `config.json`, or in the app.

### What these numbers don't show

- This counts the text Codidor sends, including requests for summaries. It isn't what a plan is charged: the AI's own steps, like reading files, come on top and are usually much more.
- The fake summaries keep every rule they are given. So this shows that Codidor passes everything on, not that a real AI writes it all down.
- **Not measured yet:** the new rules with real AIs. The study itself always writes a summary for "compact", so its older results stay comparable.
- The papers compared models of the same company or open models, on programming benchmarks. None of them switched between Claude, ChatGPT and Gemini.

```
git archive -o old.tar <old commit> src package.json     # unpack it into a folder next to a node_modules
node research/handoff-study/tokens.js <that folder>
```

## Next steps

- [x] Fix the missing messages in long compact handoffs
- [x] Fix the three bugs from the first real run
- [ ] Commit the fixes
- [x] Sign in to ChatGPT and run Claude and ChatGPT together
- [x] Fix ChatGPT's file access on Windows
- [x] Repeat that run, now that ChatGPT can work with files
- [x] Fix the request for a summary
- [x] Repeat the compact endings with the fixed request
- [ ] Watch in the next run whether ChatGPT still refuses without trying
- [x] Try one task with real AIs and read the results by hand
- [ ] Run all four tasks once and fix unclear tasks or checks
- [ ] Add tasks, and decide the number of runs from the spread in the pilot
- [ ] Fix the plan, then run the real study
- [ ] Second study: handoff in the middle of an answer
