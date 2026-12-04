// The site's forms that talk to the Worker (worker/index.js): the waitlists on the home page and
// "take me off" on the privacy page. One request each, and the form says what happened. Without
// JavaScript the browser posts the form itself and the Worker sends it to done.html.
for (const form of document.querySelectorAll('form.waitlist')) {
  const done = form.querySelector('.waitlist-done');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    let status = 0;
    let error = '';
    try {
      const res = await fetch(form.action, {
        method: 'POST',
        body: new FormData(form),
        headers: { accept: 'application/json' },
      });
      status = res.status;
      error = (await res.json().catch(() => ({}))).error ?? '';
    } catch {}
    button.disabled = false;
    done.hidden = false;
    done.textContent =
      status === 200
        ? (form.dataset.ok ?? 'Got it. You’ll get one email when it’s ready.')
        : error === 'email'
          ? 'That email doesn’t look right. Check it and try again.'
          : error === 'slow'
            ? 'Too many tries. Wait a minute and try again.'
            : error === 'busy'
              ? 'Too many sign-ups today. Please try again tomorrow.'
              : 'That didn’t save. Please try again in a minute.';
    if (status === 200) {
      // The button is about to disappear: keep keyboard and screen reader users on the answer.
      form.querySelector('.waitlist-row').hidden = true;
      done.tabIndex = -1;
      done.focus();
    }
  });
}
