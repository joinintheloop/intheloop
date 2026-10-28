let electron = require("electron");
// src/app/preload/index.ts
electron.contextBridge.exposeInMainWorld("inloop", {
	listProjects: () => electron.ipcRenderer.invoke("projects:list"),
	createProject: (name) => electron.ipcRenderer.invoke("projects:create", name),
	getVoice: () => electron.ipcRenderer.invoke("voice:get"),
	setVoice: (v) => electron.ipcRenderer.invoke("voice:set", v),
	startMeeting: (project) => electron.ipcRenderer.invoke("meeting:start", project),
	say: (text, target) => electron.ipcRenderer.invoke("meeting:say", text, target),
	audio: (wav, target) => electron.ipcRenderer.invoke("meeting:audio", wav, target),
	answer: (a) => electron.ipcRenderer.invoke("meeting:answer", a),
	leave: () => electron.ipcRenderer.invoke("meeting:leave"),
	stopSpeaking: () => electron.ipcRenderer.invoke("tts:stop"),
	fakeMic: () => electron.ipcRenderer.invoke("test:fake-mic"),
	onEvent: (fn) => {
		const listener = (_, e) => fn(e);
		electron.ipcRenderer.on("event", listener);
		return () => electron.ipcRenderer.off("event", listener);
	}
});
