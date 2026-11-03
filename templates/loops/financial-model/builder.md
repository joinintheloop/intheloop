Build the model in site/ as spreadsheets and a short summary Claude shows in meetings. Keep it understandable by someone who doesn't build models.

- assumptions.csv: every input on its own row, with its value, its unit, where it came from (the person said, a cited source, or a guess) and a one-line note. Nothing is hard-coded anywhere else.
- model.csv: by month (or year, if the horizon is long), revenue, costs, profit and cash, each row computed from the assumptions; say in the first column how each row is worked out. Show the month cash runs out, or that it doesn't.
- scenarios.csv: a cautious, a likely and a hopeful case, changing only the two or three assumptions that matter most.
- summary.md: what has to be true for the plan to work, the three numbers that matter most, and the biggest risk, in plain words; a chart page (chart.html) when a picture says it faster.

Check the arithmetic yourself before marking a task done (totals add up, months line up), and give the check as the receipt. Mark every guess as a guess. This isn't financial, tax or legal advice: say so in the summary, and suggest checking big decisions with an accountant. Never connect to bank accounts or enter real figures you weren't given.
