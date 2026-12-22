# Codidor

**Never lose your work at a usage limit.** Codidor is a code editor for Windows, Mac and Linux where Claude, ChatGPT and Gemini share one chat, using the plans you already pay for.

- **One AI runs out, the next one carries on.** It knows what was said, what was done and which files changed. You don't paste or explain anything.
- **All of them run out? The chat waits** and continues by itself when the first one is back.
- **Made to save tokens, and measured.** With project memory, a new chat needed about 31% fewer tokens until the result was right than one without. That is from [my own small test](research/memory-study/README.md#results) with Claude and ChatGPT, not with Gemini, so take it as a hint and not as a promise.

I built it because I pay for all three, and every few hours one of them told me I'd hit my limit in the middle of something.

![Codidor with a chat that moved from Claude to ChatGPT](docs/screenshots/main.png)

## Download

**Windows:** get `Codidor-Setup-0.18.0.exe` from the [Releases page](https://github.com/asadal12/codidor/releases/latest) and run it. It installs just for your user, so you don't need admin rights.

The installer isn't code-signed yet, so Windows will probably show "Windows protected your PC". Click **More info** and then **Run anyway**.

After that, Codidor gets new versions by itself: it downloads them from this page in the background, checks that the file is complete and unchanged, and installs when you click **Update ready**. You can turn the download off in Settings. On Mac and Linux it tells you about a new version and opens the download.

**Mac:** get the `.dmg` for your Mac from the same page (`arm64` for Apple silicon, `x64` for Intel) and drag Codidor to Applications. The app isn't signed or notarized, so macOS may say it can't be opened. Right-click it, choose **Open**, or run `xattr -cr /Applications/Codidor.app` once in the Terminal. The Mac build is new and I haven't been able to test it on a real Mac yet.

**Linux:** get `Codidor-0.18.0-linux-x86_64.AppImage` from the same page, make it executable (`chmod +x Codidor-*.AppImage`) and start it. If it asks for FUSE, install `libfuse2` (on Ubuntu 24.04 and newer: `libfuse2t64`) or start it with `--appimage-extract-and-run`. The Linux build is new and not tested much yet.

**Android:** you don't need an app to use Codidor on your phone, the browser is enough (see [On your phone](#whats-in-it)). If you prefer an app, get `Codidor-Android-0.18.0.apk` from the same page and open it on your phone. Android asks you to allow the install. The app needs Codidor on your PC.

## Getting started

1. Open Codidor and click the plug icon on the left (AI accounts).
2. Click **Connect** for each AI you have. Codidor installs that company's official tool in the background and opens the normal sign-in page in your browser. You sign in there, the same way as on their website.
3. Open a folder or create a project, and type in the chat on the right.

You don't need all three. One works, two is already useful.

## How it works

Claude, ChatGPT and Google each have an official command line tool that signs in with your normal subscription: Claude Code, Codex and Antigravity. Codidor runs these tools for you and sends each one the whole conversation so far, including what the other AIs said.

That means:

- you use the plans you already pay for, with no API keys and no extra cost
- nothing is scraped and no passwords go through Codidor; each company handles its own sign-in
- your chats and settings stay on your PC in `%APPDATA%\Codidor\data`

If an AI hits its limit, isn't signed in, or fails, the next AI in your list answers instead. A small marker in the chat shows where the switch happened, and the line on the left changes color with each AI.

If no AI has usage left, the chat waits. Above the message box you see when it goes on and with which AI, and you can stop that or try right away. Codidor has to be open at that time. If your PC was off for longer, it asks you first.

The AIs don't just see each other's answers. They also get the thinking behind the last answer and a list of what was done (files read and changed, commands run), so the next one doesn't redo work or guess why something was done. With **The full chat** (in the **+** menu) they get the thinking behind every answer.

To save tokens, nothing is sent twice. When an AI answers again, it continues its own session and only gets what's new since its last reply, for example what ChatGPT did in between. It still knows the whole chat. Each answer shows how many tokens were sent and how many were saved. You can turn this off in Settings.

Switching is kept cheap too, based on [published research](research/handoff-study/README.md#saving-tokens-when-switching): a short chat is passed on as it is, because a summary would cost more than it saves. Only a long one is summarized, and the next summary updates the last one instead of reading everything again. How long is long depends on who takes over: in those studies a stronger model did better with a summary, and a weaker one did better with the conversation itself, so a smaller model gets the chat as it is for longer. Your own messages are always included when a summary is written.

**Project memory.** When you decide something in a chat, the AI that is answering writes one short line about it, and Codidor keeps it for the project. A new chat knows it, whichever AI you use, so you don't have to keep one endless chat or say things twice. Earlier chats can also be searched by the AIs. No extra AI runs for this. In a [test with Claude and ChatGPT](research/memory-study/README.md#results), a new chat with memory needed about 31% fewer tokens until the result was right than one without, and about 15% fewer than continuing the old chat. You can see, change and delete everything under **File → What your AIs remember**, and turn it off there or in Settings. Everything stays on your PC, but each AI you use gets the notes. Keys and passwords are left out as far as Codidor recognizes them.

**Settings.** Everything is in clear sections with a search, and each change is saved right away. You can choose the language of the answers, write instructions that every AI follows, pick a model for each AI, get a notification when an answer is ready, and keep the PC awake while an AI works.

**Round table.** When a long chat is summarized, one AI writes the summary and up to two others check it once. Each says why it agrees or what it would change, and the writer accepts or rejects every change with a reason. You see this live in the chat, can press **Skip**, and can open the result later. This makes a summary more careful, not cheaper: it adds roughly 7,000 tokens of text per summary, plus what each AI needs to start. You can turn it off in the **+** menu or in Settings.

## What's in it

**Editor.** It uses Monaco (the editor from VS Code), with a file explorer, tabs and real PowerShell terminals at the bottom. Ctrl+P opens files and Ctrl+Shift+P runs commands.

**Chat.** You pick the AI, model and effort in one place. Each message has a permission level:

- Ask: the AI only answers
- Edit files: it can change files in your folder
- Full access: it can also run commands like builds and tests

You can see every file it reads or edits and every command it runs while it works. If it goes the wrong way, just type a correction and press Enter: Codidor stops it, keeps everything it did and wrote so far, and sends your message. The Stop button keeps its work too, and **Continue** lets it carry on.

**See and undo changes.** Under every answer you see which files the AI changed. **Review** shows the old and new version side by side. **Undo** sets one file or all of them back, and **Put back** reverses that. If you or another AI changed a file again in the meantime, Codidor asks first. When a second AI takes over in the middle of a task, each one gets its own list. The next AI is told what you undid. This also covers files changed by commands, and it doesn't need Git. Folders like `node_modules` and files over 5 MB are left out. The saved versions stay on your PC and are removed after you delete the chat.

![Picking AI, model and effort](docs/screenshots/picker.png)

**Search.** Ctrl+Shift+F searches all files in your project, with match case, whole word, regex and file filters. Click a result to jump to that line. In the Chats view you can search all your chats, and Ctrl+F finds text inside the open chat. The **Chat** button at the top right (or Ctrl+Alt+B) hides the chat when you want the whole screen for code.

**Handoff.** When an AI's plan is almost used up (98% by default, you can change the reserve in Settings), Codidor stops it, saves what it had done, writes a short checkpoint and carries on with the next AI. Percentages only count when the provider reports them clearly, and some providers don't, so a single long request can still run into the limit first. You can also switch yourself in the middle of a task: pick another AI and click **Switch now**. In the **+** menu you choose whether the next AI gets a summary or the full chat, or leave that to Codidor.

**Several tasks at once.** Chats can work at the same time. With **New task in its own copy** (in the Chats view) an AI gets a separate copy of your project, including what you haven't committed yet, so it never gets in the way of you or another AI. When you like the result, **Add to project** brings only its changes back. If you changed the same lines in the meantime, nothing is overwritten and the AI can combine both versions. You can undo it like every other change. Installed packages aren't copied. This needs [Git](https://git-scm.com/downloads).

**Commits and pull requests.** The line above your files shows how many have changed. **Commit…** lets you pick the files, write a message or let your AI write it, and choose what happens: keep it on this PC, send it to GitHub, or open a pull request. Files that look like they contain passwords or keys aren't selected. Codidor uses the Git sign-in of your PC and never overwrites anything on the server. The pull request itself opens in your browser, where you check it and confirm.

**Files and photos.** Click **+**, drop files on the chat box or paste a screenshot. Up to 10 files per message, 20 MB each. Images go to the AIs that can see them, text files are sent as text.

**Projects.** A project is a folder plus a few instructions and files that every AI gets with every message, like "we use pnpm, tests are in Vitest". It works like a CLAUDE.md that ChatGPT and Gemini also read.

**Agents.** An agent is an AI with one job, like checking your code. Click **New agent** and say in one sentence what it should do: your AI writes the rest, and you can check it before saving. Or take a ready one, like Code Reviewer or Test Writer, with one click. Click an agent in the list to use it. You can also let a few of them work as a team: they work at the same time on different AIs, then read each other's notes and can answer, correct or ask each other something (with @Name) for a few rounds. When nobody has anything to add, the lead puts it all together. New agents work in all projects. Under **More settings** you can keep one in a single project instead: it is then a plain `.md` file in `.codidor/agents/`, so you can commit it with your code. You can import existing Claude Code agents or any Markdown file.

![Agents and a team of two](docs/screenshots/agents.png)

**Plugins.** Plugins teach your AIs something new. Click **Show plugins**, look around or search, and click **Add**. Codidor uses Claude Code's plugin format, but they work for every AI, not only Claude. Under **⋯ > Plugin sources** you can add other lists, for example from GitHub.

- Plugin commands become `/commands` in the chat. Type `/` to see them. Codidor turns them into the prompt, so ChatGPT and Gemini can run them too. Your own `.claude/commands` work as well.
- Skills are offered to every AI. When a task matches, the AI reads the skill's instructions first.
- Agents from plugins show up in the Agents view.
- Claude gets the plugin natively, so hooks work there too (hooks are Claude-only).

**Connectors (MCP servers).** Connectors let your AIs use other things, like GitHub or a browser. Pick a ready one, or paste whatever the connector's website shows: an address, a command, a `claude mcp add` line or a block of code. Codidor checks right away whether it works and shows what it can do. You add it once and choose which AIs may use it. Connectors you already have in Claude Code, Codex or Antigravity can be shared with the other AIs in one click. For Gemini, Codidor keeps them in Antigravity's MCP config and never touches your own entries.

**On your phone.** Click the phone icon at the bottom left, choose **From anywhere** or **Only at home** (same Wi-Fi), and scan the code with your phone's camera. You can chat, switch AIs, send photos and files and look at your project files. The work happens on your PC, so it has to be on with Codidor open. You scan once, also after a restart.

- It's off until you turn it on. Whoever has the code can use your AIs and open your projects, so don't share it. **Disconnect all phones** makes a new code.
- *From anywhere* goes over a small service I run on Cloudflare (`relay/`). It passes on messages that are encrypted between your phone and your PC and stores nothing. In the browser, the page itself also comes from there, so you have to trust it; the Android app brings its own page.
- *Only at home* isn't encrypted, so use it only in a Wi-Fi you trust.

**Usage.** It shows how much of each plan you've used, when the limits reset, and which AI did how much work over the last two weeks.

<img src="docs/screenshots/usage.png" alt="Usage view" width="360">

There is also a light theme.

![Light theme](docs/screenshots/welcome-light.png)

## Things to know

- This is an early version and I'm building it on my own. Expect rough edges and please open an issue when something breaks.
- Windows has been tested the most. The Mac build is made automatically on GitHub and is untested on real hardware. The Linux build is made there too and is new.
- When an AI takes over, it gets the conversation as text. It doesn't see the other AI's hidden reasoning, only what was actually said.
- An AI tool that's out of date can cause strange model errors. Codidor shows an **Update** button when it notices this.
- If you don't have a subscription, you can add API keys (Anthropic, OpenAI, Gemini, OpenRouter) or a local Ollama model under **Settings → Your AIs**.

## Building it yourself

You need Node.js 22.

```
npm install
npm start            # run it
npm run dist:win     # build the Windows installer (on Windows)
npm run dist:mac     # build the .dmg (on a Mac)
npm test             # run the tests
```

The code is in `src/`. `main.js` is the app window, `core/` handles the AIs and the shared conversation, and `renderer/` is the interface. `codidor-android/` is the phone page and the Android app, and `relay/` is the service for *From anywhere*. To run your own service: `cd relay`, `npx wrangler deploy`, and put its address into `src/core/relay.js`.

**Making a release:** raise the version in `package.json`, push, then push a tag like `v0.18.0`. GitHub makes the release and attaches the Windows, Mac, Linux and Android apps.

## Plans

- a code-signed installer
- asking all AIs the same question side by side

## License

MIT. See [LICENSE](LICENSE).

Codidor isn't made by or connected to Anthropic, OpenAI or Google. It just runs their official tools with your own accounts.
