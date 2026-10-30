import { contextBridge, ipcRenderer } from 'electron';
import type { InLoopApi, UiEvent } from '../shared/ipc.js';

const api: InLoopApi = {
  listProjects: () => ipcRenderer.invoke('projects:list'),
  createProject: (name, opts) => ipcRenderer.invoke('projects:create', name, opts),
  starters: () => ipcRenderer.invoke('projects:starters'),
  workList: (p) => ipcRenderer.invoke('work:list', p),
  workPreview: (p, on) => ipcRenderer.invoke('work:preview', p, on),
  workNote: (p, t, a) => ipcRenderer.invoke('work:note', p, t, a),
  workExports: (p) => ipcRenderer.invoke('work:exports', p),
  workExport: (p, path) => ipcRenderer.invoke('work:export', p, path),
  connectors: (refresh) => ipcRenderer.invoke('connectors:list', refresh),
  getAboutMe: () => ipcRenderer.invoke('brain:get'),
  getMe: () => ipcRenderer.invoke('me:get'),
  setAboutMe: (text) => ipcRenderer.invoke('brain:set', text),
  getVoice: () => ipcRenderer.invoke('voice:get'),
  setVoice: (v) => ipcRenderer.invoke('voice:set', v),
  previewClaudeVoice: (id) => ipcRenderer.invoke('voice:preview', id),
  startMeeting: (project, bookingId) => ipcRenderer.invoke('meeting:start', project, bookingId),
  addToCalendar: (project, meetingId, where) =>
    ipcRenderer.invoke('calendar:add', project, meetingId, where),
  pendingLink: () => ipcRenderer.invoke('link:pending'),
  joinInfo: (project, meetingId) => ipcRenderer.invoke('join:info', project, meetingId),
  calendar: (from, days) => ipcRenderer.invoke('projects:calendar', from, days),
  say: (text, target) => ipcRenderer.invoke('meeting:say', text, target),
  setSpeaking: (on) => ipcRenderer.invoke('meeting:speaking', on),
  playLine: (text) => ipcRenderer.invoke('meeting:play', text),
  audio: (wav, target) => ipcRenderer.invoke('meeting:audio', wav, target),
  answer: (a) => ipcRenderer.invoke('meeting:answer', a),
  leave: () => ipcRenderer.invoke('meeting:leave'),
  stopSpeaking: () => ipcRenderer.invoke('tts:stop'),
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
