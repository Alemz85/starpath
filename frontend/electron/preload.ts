import { contextBridge, ipcRenderer } from 'electron'

// Typed API exposed to renderer via window.electron
const electronAPI = {
  // App config
  getConfig: () => ipcRenderer.invoke('app:get-config'),
  setRepoPath: (p: string) => ipcRenderer.invoke('app:set-repo-path', p),
  setOnboardingComplete: (v: boolean) => ipcRenderer.invoke('app:set-onboarding-complete', v),
  setTailoringComplete: (v?: boolean) => ipcRenderer.invoke('app:set-tailoring-complete', v),
  setModels: (models: {
    pipeline: string; tailorCv: string; draftApp: string; interviewPrep: string; generateReport: string
  }) => ipcRenderer.invoke('app:set-models', models),
  setFeatures: (features: Record<string, boolean>) => ipcRenderer.invoke('app:set-features', features),
  selectFolder: () => ipcRenderer.invoke('app:select-folder'),
  selectCvPdf: () => ipcRenderer.invoke('app:select-cv-pdf'),
  validatePath: (p: string) => ipcRenderer.invoke('app:validate-path', p),
  openExternal: (url: string) => ipcRenderer.invoke('app:open-external', url),
  revealFile: (filePath: string) => ipcRenderer.invoke('app:reveal-file', filePath),
  openFile: (filePath: string) => ipcRenderer.invoke('app:open-file', filePath),

  // Application menu → renderer: one command id per item (main.ts buildMenu).
  onMenuCommand: (cb: (id: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => cb(id)
    ipcRenderer.on('menu:command', listener)
    return () => ipcRenderer.removeListener('menu:command', listener)
  },
  // Renderer → main: the sidebar's state, so View › Hide/Show Sidebar reads right.
  setSidebarVisible: (visible: boolean) => ipcRenderer.invoke('app:set-sidebar-visible', visible),

  // Data root — where personal files are served from (private/, the demo,
  // an external folder). Main resolves it with scripts/lib/data-root.mjs;
  // data-root:changed fires after a switch, once cache + watcher + chat moved.
  getDataRoot: () => ipcRenderer.invoke('app:data-root'),
  setDataPath: (value: 'demo' | null) => ipcRenderer.invoke('app:set-data-path', value),
  onDataRootChanged: (cb: (info: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, info: unknown) => cb(info)
    ipcRenderer.on('data-root:changed', listener)
    return () => ipcRenderer.removeListener('data-root:changed', listener)
  },
  privateInit: () => ipcRenderer.invoke('private:init'),
  // Absolute system-prompt file for a spawn (private overrides applied).
  resolvePrompt: (rel: string) => ipcRenderer.invoke('prompt:resolve', rel),

  // Claude checks
  checkClaude: () => ipcRenderer.invoke('app:check-claude'),
  checkClaudeAuth: () => ipcRenderer.invoke('app:check-claude-auth'),
  runClaudeLogin: () => ipcRenderer.invoke('app:run-claude-login'),

  // File system
  readFile: (path: string) => ipcRenderer.invoke('fs:read', path),
  writeFile: (path: string, content: string) => ipcRenderer.invoke('fs:write', path, content),
  fileExists: (path: string) => ipcRenderer.invoke('fs:exists', path),
  listDir: (path: string) => ipcRenderer.invoke('fs:list', path),
  listRecursive: (dir: string, ext: string) => ipcRenderer.invoke('fs:list-recursive', dir, ext),

  // Tracker writes — the one status write path (scripts/lib/status-ledger.mjs,
  // run in main under the tracker lock) and the status log it keeps.
  trackerSetStatus:     (req: unknown) => ipcRenderer.invoke('tracker:set-status', req),
  trackerStatusHistory: (query?: unknown) => ipcRenderer.invoke('tracker:status-history', query ?? {}),
  trackerAmendStatus:   (req: unknown) => ipcRenderer.invoke('tracker:amend-status', req),
  // Row writes: read, change and write in one locked step (src/lib/trackerWrite.ts).
  trackerUpsertApplication:       (args: unknown) => ipcRenderer.invoke('tracker:upsert-application', args),
  trackerUpdateApplicationFields: (args: unknown) => ipcRenderer.invoke('tracker:update-application-fields', args),

  // Application context (application-meta.yml beside applications.md,
  // scripts/lib/app-meta.mjs in main under the tracker lock).
  appMetaList:   () => ipcRenderer.invoke('app-meta:list'),
  appMetaRead:   () => ipcRenderer.invoke('app-meta:read'),
  appMetaUpdate: (req: unknown) => ipcRenderer.invoke('app-meta:update', req),

  // Agent → user Messages (data/agent-messages.jsonl, scripts/lib/messages-store.mjs
  // in main). messages:changed fires when the file changes on disk.
  messagesList:      ()             => ipcRenderer.invoke('messages:list'),
  messagesSetStatus: (req: unknown) => ipcRenderer.invoke('messages:set-status', req),
  onMessagesChanged: (cb: () => void) => {
    const listener = () => cb()
    ipcRenderer.on('messages:changed', listener)
    return () => ipcRenderer.removeListener('messages:changed', listener)
  },

  // Deadline / posting / first-scan dates per listing (data/scan-history.tsv).
  listingDates: (queries: unknown) => ipcRenderer.invoke('listings:dates', queries),

  // SQLite-backed query layer (markdown/TSV remain canonical; this is a
  // derived cache rebuilt via the watcher). No raw SQL crosses the boundary —
  // higher-level queries only.
  dbApplications:           (f?: { tier?: string; status?: string; search?: string }) => ipcRenderer.invoke('db:applications', f),
  dbScouting:               (f?: { tier?: string; search?: string })                  => ipcRenderer.invoke('db:scouting', f),
  dbScoreHistory:           (f?: { since?: string; until?: string; company?: string; tier?: string }) => ipcRenderer.invoke('db:score-history', f),
  dbPipeline:               ()                                                         => ipcRenderer.invoke('db:pipeline'),
  dbReports:                (f?: { tier?: string; search?: string })                   => ipcRenderer.invoke('db:reports', f),
  dbApplicationsWithScores: ()                                                         => ipcRenderer.invoke('db:applications-with-scores'),
  dbTrends:                 ()                                                         => ipcRenderer.invoke('db:trends'),
  dbResync:                 ()                                                         => ipcRenderer.invoke('db:resync'),
  dbRebuild:                ()                                                         => ipcRenderer.invoke('db:rebuild'),
  onDbChanged:              (cb: (sources: string[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, sources: string[]) => cb(sources)
    ipcRenderer.on('db:changed', listener)
    return () => ipcRenderer.removeListener('db:changed', listener)
  },

  // Network lens — whole-network overview derived in the main process from
  // data/network.md + the pipeline files + data/outreach.md via the repo's
  // own pure cores (scripts/lib/network-lens-core.mjs).
  networkOverview: () => ipcRenderer.invoke('network:overview'),

  // Profiles — switchable search profiles (symlink swap managed by
  // scripts/profile.mjs; main shells out to it). profile:changed fires after
  // a successful switch, once the per-profile cache + watcher are swapped.
  profileList:   ()             => ipcRenderer.invoke('profile:list'),
  profileActive: ()             => ipcRenderer.invoke('profile:active'),
  profileSwitch: (slug: string) => ipcRenderer.invoke('profile:switch', slug),
  profileCreate: (opts: { slug: string; from?: string; label?: string }) =>
    ipcRenderer.invoke('profile:create', opts),
  onProfileChanged: (cb: (slug: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, slug: string) => cb(slug)
    ipcRenderer.on('profile:changed', listener)
    return () => ipcRenderer.removeListener('profile:changed', listener)
  },

  // Chat — the conversational tab. One live generation at a time, owned by
  // main (electron/chat.ts); `chatState` is the reattach snapshot a remounting
  // renderer folds envelopes onto, `chat:event` is the single push channel.
  chatSend:          (sessionId: string | null, message: string) => ipcRenderer.invoke('chat:send', sessionId, message),
  chatStop:          (sessionId: string) => ipcRenderer.invoke('chat:stop', sessionId),
  chatState:         ()                  => ipcRenderer.invoke('chat:state'),
  chatSessions:      ()                  => ipcRenderer.invoke('chat:sessions'),
  chatSessionGet:    (id: string)        => ipcRenderer.invoke('chat:session-get', id),
  chatSessionNew:    ()                  => ipcRenderer.invoke('chat:session-new'),
  chatSessionDelete: (id: string)        => ipcRenderer.invoke('chat:session-delete', id),
  // Persists a Confirm/Dismiss on one proposal card so it survives a restart.
  chatProposalDecision: (sessionId: string, messageId: string, blockId: string, decision: unknown) =>
    ipcRenderer.invoke('chat:proposal-decision', sessionId, messageId, blockId, decision),
  onChatEvent: (cb: (envelope: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, envelope: unknown) => cb(envelope)
    ipcRenderer.on('chat:event', listener)
    return () => ipcRenderer.removeListener('chat:event', listener)
  },

  // Shell (one-shot)
  run: (cmd: string, args: string[]) => ipcRenderer.invoke('shell:run', cmd, args),

  // Logo cache (fetched by main process, stored on disk)
  fetchLogo: (company: string) => ipcRenderer.invoke('logo:fetch', company),

  // Shell (streaming)
  spawn: (id: string, cmd: string, args: string[]) => ipcRenderer.invoke('shell:spawn', id, cmd, args),
  kill: (id: string) => ipcRenderer.invoke('shell:kill', id),
  onSpawnOutput: (cb: (id: string, chunk: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string, chunk: string) => cb(id, chunk)
    ipcRenderer.on('shell:output', listener)
    return () => ipcRenderer.removeListener('shell:output', listener)
  },
  onSpawnDone: (cb: (id: string, code: number) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string, code: number) => cb(id, code)
    ipcRenderer.on('shell:done', listener)
    return () => ipcRenderer.removeListener('shell:done', listener)
  },
}

contextBridge.exposeInMainWorld('electron', electronAPI)

// Type augmentation for window.electron
export type ElectronAPI = typeof electronAPI
