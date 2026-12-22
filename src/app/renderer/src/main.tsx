import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './loop-flow.css';
import './past-work.css';
import './tips.css';
import './outer-loop.css';
import './loop-picture.css';
import './loop-landing.css';
import './put-away.css';
import './work-library.css';
import { guardNativeBridge } from './bridge-guard';
import { Recovery } from './Recovery';
import { startWindowChrome } from './window-chrome';

// Before anything calls it: time limits, and failing fast when the service is gone. It wraps the
// bridge object in place, so modules that already hold `window.inloop` are covered too.
guardNativeBridge(window.inloop);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
// The background service's states, in a root of their own so they can make the app inert. Not
// in StrictMode: its recovery read is one-shot, and a doubled effect would drop it in dev.
const recovery = document.body.appendChild(document.createElement('div'));
recovery.id = 'recovery-root';
createRoot(recovery).render(<Recovery />);
startWindowChrome();
