import { contextBridge, ipcRenderer } from 'electron';
import type { InLoopApi, UiEvent } from '../shared/ipc.js';

const api: InLoopApi = {
  listProjects: () => ipcRenderer.invoke('projects:list'),
  createProject: (name, opts) => ipcRenderer.invoke('projects:create', name, opts),
  starters: () => ipcRenderer.invoke('projects:starters'),
  pastWork: {
    available: () => ipcRenderer.invoke('pastwork:available'),
    list: () => ipcRenderer.invoke('pastwork:list'),
    read: (ids) => ipcRenderer.invoke('pastwork:read', ids),
    sources: () => ipcRenderer.invoke('pastwork:sources'),
    ideas: (req) => ipcRenderer.invoke('pastwork:ideas', req),
    add: (id, opts) => ipcRenderer.invoke('pastwork:add', id, opts ?? {}),
    log: () => ipcRenderer.invoke('pastwork:log'),
  },
  charter: (p) => ipcRenderer.invoke('charter:get', p),
  setCharter: (p, patch) => ipcRenderer.invoke('charter:set', p, patch),
  dropOnCharter: (p, drop) => ipcRenderer.invoke('charter:drop', p, drop),
  visual: (p) => ipcRenderer.invoke('visual:get', p),
  setVisual: (p, change) => ipcRenderer.invoke('visual:set', p, change, 'mac'),
  startingFeatured: () => ipcRenderer.invoke('starting:featured'),
  startingReview: (from) => ipcRenderer.invoke('starting:review', from),
  startingStart: (id, opts) => ipcRenderer.invoke('starting:start', id, opts),
  startingCancel: (id) => ipcRenderer.invoke('starting:cancel', id),
  workList: (p) => ipcRenderer.invoke('work:list', p),
  loopDetail: (p) => ipcRenderer.invoke('loop:detail', p),
  workLibrary: (q) => ipcRenderer.invoke('work:library', q),
  workPreview: (p, on) => ipcRenderer.invoke('work:preview', p, on),
  workNote: (p, t, a) => ipcRenderer.invoke('work:note', p, t, a),
  workExports: (p) => ipcRenderer.invoke('work:exports', p),
  workExport: (p, path) => ipcRenderer.invoke('work:export', p, path),
  connectors: (refresh) => ipcRenderer.invoke('connectors:list', refresh),
  outer: {
    view: () => ipcRenderer.invoke('outer:view'),
    dump: (text) => ipcRenderer.invoke('outer:dump', text),
    interview: (answers) => ipcRenderer.invoke('outer:interview', answers),
    decide: (id, item, decision) => ipcRenderer.invoke('outer:decide', id, item, decision),
    retry: (id) => ipcRenderer.invoke('outer:retry', id),
    dismiss: (offer) => ipcRenderer.invoke('outer:dismiss', offer),
  },
  getAboutMe: () => ipcRenderer.invoke('brain:get'),
  getMe: () => ipcRenderer.invoke('me:get'),
  setMe: (patch) => ipcRenderer.invoke('me:set', patch),
  setAboutMe: (text) => ipcRenderer.invoke('brain:set', text),
  brainView: () => ipcRenderer.invoke('brain:view'),
  changeBrain: (change) => ipcRenderer.invoke('brain:change', change),
  moodboards: () => ipcRenderer.invoke('moodboard:home'),
  moodboard: (key) => ipcRenderer.invoke('moodboard:view', key),
  moodboardImage: (key, id, full) => ipcRenderer.invoke('moodboard:image', key, id, full),
  moodboardAdd: (key, add) => ipcRenderer.invoke('moodboard:add', key, add),
  moodboardChange: (key, change) => ipcRenderer.invoke('moodboard:change', key, change),
  moodboardRead: (key) => ipcRenderer.invoke('moodboard:read', key),
  getVoice: () => ipcRenderer.invoke('voice:get'),
  setVoice: (v) => ipcRenderer.invoke('voice:set', v),
  previewClaudeVoice: (id) => ipcRenderer.invoke('voice:preview', id),
  hosts: {
    get: () => ipcRenderer.invoke('hosts:get'),
    set: (change) => ipcRenderer.invoke('hosts:set', change),
    use: (choice) => ipcRenderer.invoke('hosts:use', choice),
    key: (change) => ipcRenderer.invoke('hosts:key', change),
    test: (what) => ipcRenderer.invoke('hosts:test', what),
  },
  startMeeting: (project, bookingId, talk, opts) =>
    opts
      ? ipcRenderer.invoke('meeting:start', project, bookingId, talk, opts)
      : ipcRenderer.invoke('meeting:start', project, bookingId, talk),
  sharing: {
    account: () => ipcRenderer.invoke('sharing:account'),
    signIn: (how) => ipcRenderer.invoke('sharing:signin', how),
    cancelSignIn: () => ipcRenderer.invoke('sharing:signin-cancel'),
    signOut: () => ipcRenderer.invoke('sharing:signout'),
    share: (project, github) => ipcRenderer.invoke('sharing:share', project, github),
    invite: (project, github) => ipcRenderer.invoke('sharing:invite', project, github),
    joinable: () => ipcRenderer.invoke('sharing:joinable'),
    join: (from) => ipcRenderer.invoke('sharing:join', from),
    takeOver: (project, yes) => ipcRenderer.invoke('sharing:takeover', project, yes),
    seen: (project) => ipcRenderer.invoke('sharing:seen', project),
    sync: (project) => ipcRenderer.invoke('sharing:sync', project),
  },
  beta: () => ipcRenderer.invoke('beta:get'),
  setBeta: (patch) => ipcRenderer.invoke('beta:set', patch),
  addToCalendar: (project, meetingId, where) =>
    ipcRenderer.invoke('calendar:add', project, meetingId, where),
  pendingLink: () => ipcRenderer.invoke('link:pending'),
  joinInfo: (project, meetingId, kind) =>
    kind
      ? ipcRenderer.invoke('join:info', project, meetingId, kind)
      : ipcRenderer.invoke('join:info', project, meetingId),
  calendar: (from, days) => ipcRenderer.invoke('projects:calendar', from, days),
  say: (text, target, requestId) => ipcRenderer.invoke('meeting:say', text, target, requestId),
  setSpeaking: (on) => ipcRenderer.invoke('meeting:speaking', on),
  playLine: (text) => ipcRenderer.invoke('meeting:play', text),
  audio: (wav, target) => ipcRenderer.invoke('meeting:audio', wav, target),
  answer: (a) => ipcRenderer.invoke('meeting:answer', a),
  leave: () => ipcRenderer.invoke('meeting:leave'),
  stopSpeaking: () => ipcRenderer.invoke('tts:stop'),
  go: (req) => ipcRenderer.invoke('meeting:go', req),
  retryBuild: (project) => ipcRenderer.invoke('build:retry', project),
  showingPage: (page) => ipcRenderer.invoke('meeting:page', page),
  putBack: (change) => ipcRenderer.invoke('meeting:put-back', change),
  jobAction: (id, action) => ipcRenderer.invoke('meeting:job', { id, action }),
  meetingFloor: (floor, hold) => ipcRenderer.invoke('meeting:floor', { floor, hold }),
  traceRuns: (project) => ipcRenderer.invoke('trace:runs', project),
  traceRun: (project, runId) => ipcRenderer.invoke('trace:run', project, runId),
  traceWhy: (project, ref) => ipcRenderer.invoke('trace:why', project, ref),
  rateRun: (project, runId, score, note) =>
    ipcRenderer.invoke('trace:rate', project, runId, score, note),
  promoteRun: (project, runId, name) => ipcRenderer.invoke('trace:promote', project, runId, name),
  fakeMic: () => ipcRenderer.invoke('test:fake-mic'),
  onEvent: (fn) => {
    const listener = (_: unknown, e: UiEvent) => fn(e);
    ipcRenderer.on('event', listener);
    return () => ipcRenderer.off('event', listener);
  },
};

contextBridge.exposeInMainWorld('inloop', api);
