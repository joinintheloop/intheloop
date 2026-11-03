# Weekend event finder

**A phone page that gathers local events from sources you pick and lists them by weekend.**

This is a *starting point* for [In the Loop](https://github.com/jackinthesandbox/intheloop), the Mac app where you work with Claude in meetings instead of chat. It's a small, finished-looking web page you can copy and make your own: your town, your sources, the kinds of things you actually go to.

![Event cards, one colour per source](moodboard/flyers.png)

## Who it's for

Anyone who hears about the good stuff on Monday, after it happened. You don't need to know anything about websites or feeds. You tell Claude where you already look; it builds the page.

## What you'll have after the first meeting

A page on your phone listing this weekend and next, from two or three places you already trust: a library, a venue, a market, the parks department. Every event says where it came from, so you can check the details there. Turn a source off and its events leave the list.

## Use it

1. Install In the Loop on your Mac.
2. Click **Use this starting point** on In the Loop’s Starting points page, or open this link:
   `inloop://start?from=github.com/jackinthesandbox/inloop-event-finder`
3. Or, in the app, start a new project and paste this page's address:
   `https://github.com/jackinthesandbox/inloop-event-finder`

In the Loop shows you a review card first: what this is, who made it, its license (MIT), and anything it removed. Then **Start my loop from this** makes your own copy on your Mac, a new project with its own history. Nothing is shared back, and you don't need a GitHub account.

Your first meeting starts with a draft charter filled in from this starting point. Check it: Claude will ask you a few things, like:

- Where do you live, and how far will you go on a weekend?
- Where do you already hear about things to do?
- What kinds of things do you want to see?
- What should it leave out?
- Do you look on Thursday night or Saturday morning?

## Make it yours

The events here are samples, so the page works the moment you open it. In your meetings you can say things like:

- "Add the Central Library's events page as a source."
- "Leave out anything after 10 pm."
- "Only free things on Sundays."
- "Make it feel like a gig poster." (Or pin a flyer you like to the moodboard.)

## What's in this folder

| | |
|---|---|
| `site/` | The page itself: `index.html`, `style.css`, `events.js` (the sample sources and events) and `app.js`, which lists them by weekend and remembers which sources you turned off (in the browser's storage, nothing sent anywhere). This is what gets copied into your project. |
| `moodboard/` | Three pictures that set the look: the colours, the type, and the event cards. They're pinned to your new loop's moodboard. |
| `inloop.json` | The starting point's details for In the Loop: its name, the draft charter, the kickoff questions, the moodboard. The format is explained in In the Loop's guide for people who make starting points. |
| `LICENSE` | MIT: copy it, change it, use it for anything. |

There's nothing to install and nothing that runs on your Mac. Open `site/index.html` in a browser to see it.

## License

MIT. See [LICENSE](LICENSE).
