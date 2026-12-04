# Contributing to In the Loop

Thanks for looking. There are three good ways to help, and none of them needs you to know the whole codebase.

## Share a loop

A loop is one way of working with In the Loop (plan an event, coach towards a goal, write a thesis) as a folder of plain text. It is the easiest thing to contribute, and it doesn't need code.

1. Write it as a personal loop first, in `~/InTheLoop/loops/<id>/`, and use it for a few meetings.
2. Read [`templates/loops/README.md`](templates/loops/README.md): the contract, the three moments and the checklist.
3. Check it from a checkout of this repo, after `npm ci`: `npx tsx scripts/loop-check.ts ~/InTheLoop/loops/<id>`.
4. Open a pull request that adds the folder to `templates/loops/`. Say who it's for and what a good first meeting looks like.

A loop changes what Claude makes and how meetings run. It can't change what Claude is allowed to do, so a loop can't bring skills, hooks or commands.

Not ready for a pull request? Post it under **Show your loop** in Discussions.

## Report a bug or suggest an idea

Use the issue forms: **Bug** for something that broke, **Idea** for something you wish it did. For a bug, the most useful things are what you did, what happened, your Mac and macOS version, and the lines around the problem in `~/Library/Logs/In the Loop/shell.log`. Read the log before you paste it: it can hold names of your loops.

Questions go in Discussions under **Help**.

For a security problem, don't open an issue: see [`SECURITY.md`](SECURITY.md).

## Send a fix

1. **Branch and keep it small.** One change per pull request, so it can be read in one go.
2. **Run the checks.** `npm ci`, then `npm run check` (typecheck, lint and tests). It must exit 0. Read its exit code, not a filtered tail of its output.
3. **Format with Biome:** `npm run format`. Prettier isn't used here.
4. **Fill in the pull request template:** why, what changed, and how you checked it. For a UI change, add before and after screenshots (`npm run app:build && npx tsx scripts/ui-shots.ts` takes them).
5. **Real decisions get a decision record.** If someone could reasonably have chosen differently, add `docs/decisions/NNN-title.md` from [`000-template.md`](docs/decisions/000-template.md): context, options, choice, why. Take the next free number. If the change alters how the app works, update [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) in the same pull request.
6. **Changing a prompt or a tool?** Run the affected eval cases before and after (`npm run eval -- <case> --repeat 3`) and put the numbers in the pull request. Evals use your own Claude plan or key.

Pull requests are squash-merged, and the squash message says why. Each one is reviewed and its checks are run before it merges; a maintainer runs them on their own machine for now, so a pull request from a fork can take a little while.

## How the repo is laid out

- `src/core/`: everything that isn't UI (meetings, the builder, guards, evals, traces). No CLI or app imports here.
- `src/cli/`, `src/app/`, `src/service/`: the terminal, the window and the service the Mac app talks to.
- `mac/`: the native Mac app (SwiftUI). `ios/`: the iPhone app. `light/`: In the Loop for Chrome, which imports nothing from `src/`.
- `prompts/`: what the agents are told. A change here is a harness change and shows up in traces and evals.
- `templates/`: loops, the project template and the craft guides each new loop gets.
- `docs/`: architecture, decision records, the devlog and research.

[`CLAUDE.md`](CLAUDE.md) has more on working in this repo, including the gotchas that cost time before.

## Be kind

Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE), like the rest of the project.
