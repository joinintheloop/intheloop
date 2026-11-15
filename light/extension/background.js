// The side panel does the work; this only opens it and passes the keyboard shortcut along.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'point') return;
  chrome.runtime.sendMessage({ type: 'loupe:toggle-point' }).catch(() => {
    // The panel is closed; clicking the Loupe icon opens it.
  });
});
