'use strict';
// Default AIs and settings. Saved to <userData>/config.json on first start and editable in Settings.
//
// model / effort: '' means the tool's own default. modelArgs / effortArgs are inserted at {mode}.
// CLI args placeholders:
//   {instruction}  the instruction (or, for promptMode "arg", the whole conversation)
//   {mode}         replaced by modeArgs[mode] (ask / edit / full)
// promptMode:
//   stdin  -> conversation is piped to standard input
//   arg    -> conversation is passed as the prompt argument (falls back to file when too long)
//   file   -> conversation is written to a file the AI is told to read
// resumeArgs: how to continue the AI's own saved session ({sid}); resumePromptMode: prompt mode when continuing

function defaultConfig() {
  return {
    version: 4,
    autoSwitch: true,
    proactiveHandoff: true,
    handoffRemainingPercent: 2,
    handoffContext: 'auto',  // auto = a stronger AI gets a summary, a weaker one the chat itself for longer; compact; full
    roundTable: true,        // the other AIs check a summary before it is used. Better, but costs extra
    summaryFromTokens: 6000, // compact handoff: only write a summary when more than this is new. Below that it costs more than it saves
    cooldownMinutes: 60,
    autoContinue: true,    // no AI has usage left: continue by itself when the first one is back
    autoUpdate: true,      // download new versions in the background
    memory: true,          // notes and earlier chats of a project for new chats
    reuseSessions: true,   // an AI that answers again only gets what is new since its last reply
    language: '',          // language of the answers; empty = the language the user writes in
    instructions: '',      // the user's own instructions for every AI
    notify: true,          // tell the user when an answer is ready and the window isn't in front
    keepAwake: false,      // no sleep while an AI works
    teamRounds: 3,         // how many rounds team agents may talk to each other (1 = no discussion)
    remote: { mode: 'off', port: 4789, token: '' }, // use from the phone; off until the user turns it on
    defaultProvider: 'claude',
    defaultMode: 'edit',
    order: ['claude', 'codex', 'agy', 'anthropic-api', 'openai-api', 'gemini-api', 'openrouter-api', 'ollama'],
    providers: [
      {
        id: 'claude', name: 'Claude', type: 'cli', enabled: true, color: '#d97757', account: 'claude',
        command: 'claude', args: ['-p', '{mode}', '{instruction}'], promptMode: 'stdin',
        modeArgs: { ask: [], edit: ['--permission-mode', 'acceptEdits'], full: ['--dangerously-skip-permissions'] },
        model: '', effort: '', modelArgs: ['--model', '{model}'], effortArgs: ['--effort', '{effort}'], models: 'claude', stream: 'claude', resumeArgs: ['--resume', '{sid}'],
        timeoutSec: 1800, maxContextChars: 600000
      },
      {
        id: 'codex', name: 'ChatGPT', type: 'cli', enabled: true, color: '#10a37f', account: 'codex',
        command: 'codex', args: ['exec', '--skip-git-repo-check', '{mode}', '{instruction}'], promptMode: 'stdin',
        modeArgs: { ask: ['--sandbox', 'read-only'], edit: ['--sandbox', 'workspace-write'], full: ['--dangerously-bypass-approvals-and-sandbox'] },
        model: '', effort: '', modelArgs: ['-m', '{model}'], effortArgs: ['-c', 'model_reasoning_effort={effort}'], models: 'codex', stream: 'codex', resumeArgs: ['resume', '{sid}'], resumePromptMode: 'arg',
        timeoutSec: 1800, maxContextChars: 600000
      },
      {
        id: 'agy', name: 'Gemini', type: 'cli', enabled: true, color: '#4285f4', account: 'agy',
        command: 'agy', args: ['-p', '{instruction}', '{mode}'], promptMode: 'arg',
        modeArgs: { ask: ['--mode', 'plan'], edit: ['--mode', 'accept-edits'], full: ['--dangerously-skip-permissions'] },
        model: '', effort: '', modelArgs: ['--model', '{model}'], effortArgs: ['--effort', '{effort}'], models: 'agy', resumeArgs: ['--conversation', '{sid}'], sessionFrom: 'agy-cache',
        timeoutSec: 1800, maxContextChars: 1500000
      },
      {
        id: 'anthropic-api', name: 'Claude API', type: 'anthropic', enabled: false, color: '#c15f3c',
        baseUrl: 'https://api.anthropic.com/v1', model: '', apiKey: '', maxTokens: 8192, maxContextChars: 600000,
        note: 'Pay-per-use key from console.anthropic.com. Chat only (cannot edit files).'
      },
      {
        id: 'openai-api', name: 'OpenAI API', type: 'openai', enabled: false, color: '#0e8a6c',
        baseUrl: 'https://api.openai.com/v1', model: '', apiKey: '', maxContextChars: 400000,
        note: 'Pay-per-use key from platform.openai.com. Chat only (cannot edit files).'
      },
      {
        id: 'gemini-api', name: 'Gemini API', type: 'gemini', enabled: false, color: '#1a73e8',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: '', apiKey: '', maxContextChars: 1500000,
        note: 'Key from aistudio.google.com (has a free tier). Chat only (cannot edit files).'
      },
      {
        id: 'openrouter-api', name: 'OpenRouter', type: 'openai', enabled: false, color: '#6366f1',
        baseUrl: 'https://openrouter.ai/api/v1', model: '', apiKey: '', maxContextChars: 400000,
        note: 'One key for hundreds of models (DeepSeek, Mistral, Llama, Grok …). Chat only.'
      },
      {
        id: 'ollama', name: 'Local (Ollama)', type: 'openai', enabled: false, color: '#64748b',
        baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', apiKey: '', maxContextChars: 100000,
        note: 'Free and offline. Install from ollama.com, then "ollama pull llama3.2". Chat only.'
      }
    ]
  };
}

module.exports = { defaultConfig };
