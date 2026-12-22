// Made by scripts/sample-meeting.ts. The booking works, and sends nothing anywhere.
const said = document.querySelector('.said');
const times = [...document.querySelectorAll('.times button')];
for (const b of times) {
  b.addEventListener('click', () => {
    for (const x of times) x.setAttribute('aria-pressed', String(x === b));
    said.textContent = 'Held: ' + b.querySelector('b').textContent + ' at ' + b.querySelector('span').textContent + '. (A sample, so nothing was booked.)';
  });
}
document.querySelector('.send')?.addEventListener('click', () => {
  said.textContent = 'Thanks, we’ll call. (A sample, so nothing was sent.)';
});
