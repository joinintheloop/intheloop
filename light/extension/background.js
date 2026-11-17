// The side panel does the work; this only opens it and passes the keyboard shortcut along.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'point') return;
  chrome.runtime.sendMessage({ type: 'loop:toggle-point' }).catch(() => {
    // The panel is closed; clicking the In the Loop icon opens it.
  });
});
