'use strict';
// Fixture process exercising the real CLI wire adapters without calling an AI account.
let input = '';
process.stdin.setEncoding('utf8'); process.stdin.on('data', d => input += d);
process.stdin.on('end', () => {
  const args = process.argv.slice(2), style = args.includes('--json') ? 'codex' : 'claude';
  const emit = e => console.log(JSON.stringify(e));
  const reply = args.includes('--quota-answer') ? 'Your quota is healthy and the usage limit has not been reached.' : 'Image received';
  if (args.includes('--plain-answer')) { console.log('Your quota is healthy and the usage limit has not been reached.'); return; }
  if (args.includes('--plain-limit')) { console.log('Usage limit reached|1999999999'); return; }
  if (args.includes('--limit-error')) { emit({ type: 'result', is_error: true, subtype: 'error_during_execution', result: 'Usage limit reached|1999999999' }); return; }
  if (args.includes('--slow')) {
    emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'fixture.txt' } }] } });
    setTimeout(() => process.exit(0), 15000); return;
  }
  if (style === 'claude') {
    if (args.includes('--input-format')) {
      const j = JSON.parse(input);
      if (!j.message.content.some(c => c.type === 'image' && c.source.data)) throw new Error('Missing image bytes');
    }
    emit({ type: 'system', subtype: 'init', model: 'fixture', session_id: 'fixture-session' });
    emit({ type: 'assistant', message: { content: [{ type: 'text', text: reply }], usage: { input_tokens: 120, output_tokens: 3 } } });
    emit({ type: 'rate_limit_event', rate_limit_info: { ...(args.includes('--ambiguous-quota') ? { utilization: 1 } : { usedPercentage: 98 }), resetsAt: Math.floor(Date.now()/1000) + 60 } });
    emit({ type: 'result', subtype: 'success', result: reply });
  } else {
    const i = args.indexOf('--image');
    if (i < 0 || !require('fs').existsSync(args[i + 1])) throw new Error('Missing image flag or file');
    emit({ type: 'thread.started', thread_id: 'fixture-thread' });
    emit({ type: 'item.completed', item: { type: 'agent_message', text: reply } });
    emit({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 3 } });
  }
});
