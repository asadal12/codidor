# Does the project memory save tokens?

Codidor can remember what was decided in a project, so a new chat doesn't start from zero. This study measures with the real AIs whether that saves tokens, and whether the work is still right.

## What the research says

| Paper | What it found | What Codidor does because of it |
|---|---|---|
| [MemoryTax](https://arxiv.org/abs/2610.29823) | Letting an AI build a memory cost more than sending the whole history. An agent that searches the raw history when it needs to was best. | No AI runs for the memory. The old chats are saved as text files that can be searched. |
| [Context Has a Price](https://arxiv.org/abs/2611.22238) | Text that changes early in the prompt makes everything after it uncached. Prepared packages of evidence saved steps, but cost 33–42% more. | The instruction never changes. Notes are given once, at the start of a chat. |
| [Evaluating AGENTS.md](https://arxiv.org/abs/2602.11988) | Files that are always in the context cost over 20% more and didn't help, except for facts the project doesn't show. | At most 2,000 characters of notes, only facts that can't be seen in the project. |
| [CoReMem](https://arxiv.org/abs/2611.17316) | Short plain notes with exact values saved steps and tokens. Reasoning text didn't help. | One line per fact, exact values, no reasoning. |
| [Six Pitfalls](https://arxiv.org/abs/2612.15434) | Without counting the cache separately, a saving can turn out to be a loss. | Fresh, cached and written tokens are counted separately and added up with list prices. |

## Method

1. **Chat 1.** An AI builds a small part of a project. The user says what was decided for the next part, changes one decision later, and asks not to write any of it into the project. About 80,000 characters of other conversation follow. Ten notes about other things are added, as a grown project would have.
2. **Chat 2.** The user asks for the next part "as we decided". Hidden checks run the code.
3. If something decided is wrong, the user says everything again and the AI corrects it. **That counts too**, because it is what happens in real life.

How the AI can know the decisions:

| | |
|---|---|
| New chat, no memory | It can't. |
| New chat with project memory | Notes from chat 1, and chat 1 as a file it can search. |
| New chat, old chats as files only | Only the file, no notes. |
| Old chat continued | No new chat. The old one goes on with a compact handoff, the cheapest way before the memory. |

A second, small job needs nothing from chat 1. It shows what the memory costs when it is useless. It is done twice without memory, which shows how much two equal runs differ by chance.

Every comparison is between the same project, the same chat 1 and the same AI. The order is random. Requests to one company never overlap. The range is a bootstrap range over whole first chats.

**Written down before the main run:** (1) with memory more decisions are kept than without; (2) with memory it costs less until it is right than without memory, and less than continuing the old chat; (3) when the memory isn't needed, it costs at most 5% more.

**First one task, then the others.** The task "refunds" was used to find problems and improve the memory. The other three were not looked at before the memory was finished, so the main result can't be a memory made to fit its own test.

## Results

22 December 2026, Claude Sonnet 5.5 and ChatGPT GPT-6 Luna. Main run: 3 tasks, 6 first chats, 66 second chats.

**When the job needs what was decided earlier** (average of 12 second chats per row, both AIs)

| | Decisions kept | All checks right at once |
|---|---|---|
| New chat, no memory | 0% | 0 of 12 |
| New chat, old chats as files only | 75% | 7 of 12 |
| Old chat continued | 100% | 10 of 12 |
| **New chat with project memory** | **94%** | **7 of 12** |

**What the memory needs until the result is right, compared with** (pairs with the same first chat)

| | Tokens | Cost at list prices | Range (cost) |
|---|---|---|---|
| New chat, no memory | −31% | −25% | −40% to −5% |
| Old chats as files only | −25% | −29% | −45% to −10% |
| Old chat continued | −15% | −61% | −77% to −33% |
| No memory, when the memory isn't needed | −2% | +1% | −5% to +4% |
| (noise: the same thing twice) | 0% | +1% | 0% to +1% |

The cost against the old chat falls so much mostly for ChatGPT (−79%, Claude −26%), because in half of those chats the more expensive Claude had to write the summary.

All three expectations came true. With notes, no AI ever searched the old chats (0 of 18). Without notes, Claude always did and ChatGPT only in 3 of 6 cases, and in the other 3 it guessed. So the notes are what works, and the searchable chats are a safety net that costs almost nothing.

### What went wrong, and what was changed

- **First small run:** ChatGPT wrote no notes at all, and a long note of Claude was cut off. Now there is one short reminder at the end of each request, notes may be longer, and if an AI still writes nothing, a clear "we decided …" is kept in the user's own words.
- **Main run:** Claude guessed a note number it had never been given, and Codidor replaced the wrong note. "At most 4 hours" was lost, and both AIs then built it wrong (2 of the 12). Now a number only counts if both notes are about the same thing. This was fixed after the main run and is covered by a test with the same two notes. **The numbers above are from before the fix.** It was not measured again.
- In one more case ChatGPT had the right note and didn't follow it.
- In one first chat ChatGPT built a small mistake into part 1. All second chats built on it fail two checks that have nothing to do with memory, 2 of 12 in every row, and the user's second message counts there too. Without those messages the memory saves 40% of the tokens against no memory and 17% against the old chat. This was worked out after seeing the results.

### What this can't tell

- Six first chats are few. The direction is clear, the exact percentages are not.
- The projects are small. In a large project the AI reads more code, and the share saved gets smaller.
- All first chats say "this is what we decided", so noticing a decision was easy. The rule for the user's own words was written after seeing one of these chats. It was needed in 2 of the 6.
- What the notes cost in chat 1 (about 180 tokens of instruction, plus the notes) is not in the table.
- Gemini isn't in it, because it reports no tokens. Plans don't publish how they count tokens, so list prices are only a stand-in.

## Run it

```
node research/memory-study/run.js --name mine          shows the plan, sends nothing
node research/memory-study/run.js --name mine --yes    uses your normal plans
node research/memory-study/report.js mine
node --test research/memory-study/study.test.js        checks the study with made-up AIs
```
