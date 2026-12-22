'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const inv = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const on = (ch) => (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); };

contextBridge.exposeInMainWorld('codi', {
  fs: {
    list: inv('fs:list'), read: inv('fs:read'), readText: inv('fs:readText'), walk: inv('fs:walk'), search: inv('fs:search'), write: inv('fs:write'), create: inv('fs:create'),
    rename: inv('fs:rename'), trash: inv('fs:trash'), reveal: inv('fs:reveal'), stat: inv('fs:stat'), watch: inv('fs:watch'),
    onChanged: on('fs:changed')
  },
  openFolderDialog: inv('dialog:openFolder'),
  pty: {
    create: inv('pty:create'),
    write: (id, d) => ipcRenderer.send('pty:write', id, d),
    resize: (id, c, r) => ipcRenderer.send('pty:resize', id, c, r),
    kill: (id) => ipcRenderer.send('pty:kill', id),
    onData: on('pty:data'), onExit: on('pty:exit')
  },
  ai: {
    state: inv('ai:state'), saveConfig: inv('ai:saveConfig'), resetConfig: inv('ai:resetConfig'), clearCooldowns: inv('ai:clearCooldowns'),
    handoff: inv('ai:handoff'), skipTable: inv('ai:skipTable'), send: inv('ai:send'), continueNow: inv('ai:continueNow'), stopWaiting: inv('ai:stopWaiting'), models: inv('ai:models'), cancel: inv('ai:cancel'), compact: inv('ai:compact'), test: inv('ai:test'), onEvent: on('ai:event')
  },
  mcp: { list: inv('mcp:list'), save: inv('mcp:save'), remove: inv('mcp:remove'), meta: inv('mcp:meta'), test: inv('mcp:test'), read: inv('mcp:read'), ready: inv('mcp:ready'), scan: inv('mcp:scan'), import: inv('mcp:import') },
  plugins: { state: inv('plugins:state'), catalog: inv('plugins:catalog'), addMarketplace: inv('plugins:addMarketplace'), updateMarketplace: inv('plugins:updateMarketplace'), removeMarketplace: inv('plugins:removeMarketplace'),
    install: inv('plugins:install'), update: inv('plugins:update'), uninstall: inv('plugins:uninstall'), enable: inv('plugins:enable'), addLocal: inv('plugins:addLocal'), commands: inv('plugins:commands'),
    onChanged: on('plugins:changed') },
  attachments: { pick: inv('attachments:pick'), add: inv('attachments:add'), open: inv('attachments:open') },
  changes: { file: inv('changes:file'), undo: inv('changes:undo') },
  chats: { list: inv('chats:list'), get: inv('chats:get'), create: inv('chats:create'), patch: inv('chats:patch'), remove: inv('chats:delete'), search: inv('chats:search') },
  git: { status: inv('git:status'), files: inv('git:files'), save: inv('git:save'), pull: inv('git:pull'), home: inv('git:home'), connect: inv('git:connect'), message: inv('git:message'), begin: inv('git:begin') },
  tasks: { create: inv('tasks:create'), state: inv('tasks:state'), add: inv('tasks:add'), sync: inv('tasks:sync'), discard: inv('tasks:discard') },
  update: { get: inv('update:get'), check: inv('update:check'), install: inv('update:install'), onState: on('update:state') },
  state: { get: inv('state:get'), set: inv('state:set') },
  acc: { info: inv('acc:info'), status: inv('acc:status'), statusOne: inv('acc:statusOne'), steps: inv('acc:steps'),
    connect: inv('acc:connect'), update: inv('acc:update'), cancel: inv('acc:cancel'), input: (id, t) => ipcRenderer.send('acc:input', id, t), onEvent: on('acc:event') },
  agents: { list: inv('agents:list'), save: inv('agents:save'), remove: inv('agents:remove'), templates: inv('agents:templates'),
    importFiles: inv('agents:import'), detectClaude: inv('agents:detectClaude'), importClaude: inv('agents:importClaude'), design: inv('agents:design'), draft: inv('agents:draft'), onChanged: on('agents:changed') },
  usage: { get: inv('usage:get') },
  memory: { get: inv('memory:get'), edit: inv('memory:edit') },
  projects: { list: inv('projects:list'), save: inv('projects:save'), remove: inv('projects:remove'), touch: inv('projects:touch'), createFolder: inv('projects:createFolder'), context: inv('projects:context') },
  bridge: { status: inv('bridge:status'), setMode: inv('bridge:setMode'), newCode: inv('bridge:newCode'), qr: inv('bridge:qr'), onStatus: on('bridge:status') },
  openFilesDialog: inv('dialog:openFiles'),
  openExternal: inv('app:openExternal'),
  homeDir: inv('app:homeDir'),
  win: { overlay: inv('win:overlay'), action: inv('win:action') },
  onMenu: on('menu'),
  onOpenFolder: on('app:openFolder'),
  platform: process.platform
});
