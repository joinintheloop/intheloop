# Household groceries

**A shared grocery list for your phone, sorted by aisle, with what's for dinner.**

This is a *starting point* for [In the Loop](https://github.com/jackinthesandbox/intheloop), the Mac app where you work with Claude in meetings instead of chat. It's a small, finished-looking web page you can copy and make your own: your shop's aisles, your household's dinners, your colours.

![The grocery list on a phone](moodboard/aisles.png)

## Who it's for

A household that shops together, or takes turns, and keeps forgetting the basil. You don't need to know anything about websites. You talk; Claude builds.

## What you'll have after the first meeting

Your own list on your phone, in your shop's aisle order, with this week's dinners on it. Tap a dinner and what it needs goes on the list. Tick things off as you go round the shop.

## Use it

1. Install In the Loop on your Mac.
2. Click **Use this starting point** on In the Loop’s Starting points page, or open this link:
   `inloop://start?from=github.com/jackinthesandbox/inloop-grocery-list`
3. Or, in the app, start a new project and paste this page's address:
   `https://github.com/jackinthesandbox/inloop-grocery-list`

In the Loop shows you a review card first: what this is, who made it, its license (MIT), and anything it removed. Then **Start my loop from this** makes your own copy on your Mac, a new project with its own history. Nothing is shared back, and you don't need a GitHub account.

Your first meeting starts with a draft charter filled in from this starting point. Check it: Claude will ask you a few things, like:

- Who shops in your house, and do you shop together?
- Which shop do you go to most, and what order are its aisles in?
- What do you cook most weeks?
- Anything you never want to run out of?
- Any diets, allergies or things nobody will eat?

## Make it yours

Everything here is a suggestion. In your meetings you can say things like:

- "Put the aisles in the order of the grocery store on Main Street."
- "Add tacos on Fridays."
- "Make it purple." (Or pin a picture to the moodboard and say "like this".)
- "Let both of us add things." (Claude will explain the choices; today it keeps the list on one phone.)

## What's in this folder

| | |
|---|---|
| `site/` | The page itself: `index.html`, `style.css`, and `app.js`, which keeps the list on your phone (in the browser's storage, nothing sent anywhere). This is what gets copied into your project. |
| `moodboard/` | Three pictures that set the look: the colours, the type, and the aisle cards. They're pinned to your new loop's moodboard. |
| `inloop.json` | The starting point's details for In the Loop: its name, the draft charter, the kickoff questions, the moodboard. The format is explained in In the Loop's guide for people who make starting points. |
| `LICENSE` | MIT: copy it, change it, use it for anything. |

There's nothing to install and nothing that runs on your Mac. Open `site/index.html` in a browser to see it.

## License

MIT. See [LICENSE](LICENSE).
