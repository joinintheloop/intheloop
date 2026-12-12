// Asks for the microphone once, for the extension. A side panel can't show Chrome's prompt, so the
// panel opens this page in a small window the first time someone holds ⌥ to talk; once allowed, the panel can listen.
const said = document.getElementById('said');
const allow = document.getElementById('allow');

allow.onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    said.textContent = 'Done. Back in the note, hold ⌥ and speak.';
    allow.hidden = true;
    setTimeout(() => window.close(), 1800);
  } catch {
    said.textContent =
      'Chrome blocked it. Click the icon at the right of the address bar to allow the microphone, then try again.';
  }
};
