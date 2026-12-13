# Codidor

I pay for Claude, ChatGPT and Google's AI plan. Every few hours one of them tells me I've hit my limit, and I have to copy the whole conversation into another app and explain everything again.

Codidor fixes that for me. It's a small code editor for Windows where all three AIs sit in the same chat. When Claude runs out, ChatGPT picks up with the full conversation, then Gemini if needed. You don't have to switch apps or paste anything.

![Codidor with a chat that moved from Claude to ChatGPT](docs/screenshots/main.png)

## Download

Get `Codidor-Setup-0.9.0.exe` from the [Releases page](https://github.com/asadal12/codidor/releases/latest) and run it. It installs just for your user, so you don't need admin rights.

The installer isn't code-signed yet, so Windows will probably show "Windows protected your PC". Click **More info** and then **Run anyway**.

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

The AIs don't just see each other's answers. They also get each other's thought process and a list of what was done (files read and changed, commands run), so the next one doesn't redo work or guess why something was done.

To save tokens, nothing is sent twice. When an AI answers again, it continues its own session and only gets what's new since its last reply, for example what ChatGPT did in between. It still knows the whole chat. Each answer shows how many tokens were sent and how many were saved. You can turn this off in Settings.

## What's in it

**Editor.** It uses Monaco (the editor from VS Code), with a file explorer, tabs and real PowerShell terminals at the bottom. Ctrl+P opens files and Ctrl+Shift+P runs commands.

**Chat.** You pick the AI, model and effort in one place. Each message has a permission level:

- Ask: the AI only answers
- Edit: it can change files in your folder
- Full: it can also run commands like builds and tests

You can see every file it reads or edits and every command it runs while it works. If it goes the wrong way, just type a correction and press Enter: Codidor stops it, keeps everything it did and wrote so far, and sends your message. The Stop button keeps its work too, and **Continue** lets it carry on.

![Picking AI, model and effort](docs/screenshots/picker.png)

**Search.** Ctrl+Shift+F searches all files in your project, with match case, whole word, regex and file filters. Click a result to jump to that line. In the Chats view you can search all your chats, and Ctrl+F finds text inside the open chat. The **Chat** button at the top right (or Ctrl+Alt+B) hides the chat when you want the whole screen for code.

**Projects.** A project is a folder plus a few instructions and files that every AI gets with every message, like "we use pnpm, tests are in Vitest". It works like a CLAUDE.md that ChatGPT and Gemini also read.

**Agents.** Save roles like Code Reviewer or Test Writer, each with its own instructions, AI and model. You can also pick a few of them as a team: they work at the same time on different AIs, then read each other's notes and can answer, correct or ask each other something (with @Name) for a few rounds. When nobody has anything to add, the lead puts it all together. Agents are plain `.md` files in `.codidor/agents/`, so you can commit them with your code. You can import existing Claude Code agents or any Markdown file.

![Agents and a team of two](docs/screenshots/agents.png)

**Plugins and MCP servers.** Codidor uses Claude Code's plugin format, so you can add marketplaces like `anthropics/claude-plugins-official` and install plugins with one click. What makes it different: they work for every AI, not only Claude.

- Plugin commands become `/commands` in the chat. Type `/` to see them. Codidor turns them into the prompt, so ChatGPT and Gemini can run them too. Your own `.claude/commands` work as well.
- Skills are offered to every AI. When a task matches, the AI reads the skill's instructions first.
- Agents from plugins show up in the Agents view.
- Claude gets the plugin natively, so hooks work there too (hooks are Claude-only).

MCP servers are set up once and shared. Add one (or paste the JSON block from its README), pick which AIs may use it, and click Test to see its tools. Servers you already set up in Claude Code or Codex can be shared with the other AIs in one click. For Gemini, Codidor keeps its servers in Antigravity's MCP config and never touches your own entries.

**Usage.** It shows how much of each plan you've used, when the limits reset, and which AI did how much work over the last two weeks.

<img src="docs/screenshots/usage.png" alt="Usage view" width="360">

There is also a light theme.

![Light theme](docs/screenshots/welcome-light.png)

## Things to know

- This is an early version and I'm building it on my own. Expect rough edges and please open an issue when something breaks.
- Only Windows has an installer for now. The code should work on macOS and Linux, but I haven't built or tested it there.
- When an AI takes over, it gets the conversation as text. It doesn't see the other AI's hidden reasoning, only what was actually said.
- An AI tool that's out of date can cause strange model errors. Codidor shows an **Update** button when it notices this.
- If you don't have a subscription, you can add API keys (Anthropic, OpenAI, Gemini, OpenRouter) or a local Ollama model in Settings.

## Building it yourself

You need Node.js 22.

```
npm install
npm start            # run it
npm run dist:win     # build the Windows installer (on Windows)
```

The code is in `src/`. `main.js` is the app window, `core/` handles the AIs and the shared conversation, and `renderer/` is the interface.

## Plans

- macOS and Linux builds
- automatic updates
- a code-signed installer
- a diff view to accept or undo what the AI changed
- asking all AIs the same question side by side

## License

MIT. See [LICENSE](LICENSE).

Codidor isn't made by or connected to Anthropic, OpenAI or Google. It just runs their official tools with your own accounts.
