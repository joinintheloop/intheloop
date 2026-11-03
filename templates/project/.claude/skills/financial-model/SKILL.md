---
name: financial-model
description: What an excellent financial or spreadsheet model looks like and how to build one as .csv sheets with formulas. Use for any budget, forecast, pricing, break-even, cash or unit-economics work.
---

# Financial or spreadsheet model

A great model answers the person's question (when do we break even? can we afford it? what should we charge?) at a glance, and lets them change one assumption and trust every number that follows.

## What excellent looks like
- **Assumptions on their own sheet.** `assumptions.csv`: one input per row, with its value, unit and where it came from ("Priya, kickoff meeting", "estimate: check"). Every number the person gave you is here, once. Your own estimates are marked as estimates, and anything you'd need to guess is a question instead.
- **Formulas, not typed results.** Every computed cell in the model is a formula that traces back to the assumptions: `=assumptions!B4*12`, `=SUM(B2:B13)`, `"=MIN(B5*(1+assumptions!B6),assumptions!B7)"`. Never type a number you calculated in your head; if an input changes, everything downstream must change with it.
- **Built for reading.** Keep each sheet narrow, about 8 columns or fewer, so it reads on a screen and a phone without scrolling sideways: for a monthly model, months down the rows usually beats twelve columns across. Rows are grouped (revenue lines, then a revenue total; cost lines, then a cost total; then profit, cumulative profit, cash). Labels say the unit ("Members (end of month)", "Rent ($/month)").
- **The answer is visible.** A summary row or small `summary.csv` with the handful of numbers that matter: break-even month, cash low point, the funding needed, year-one totals.
- **The answer fits on a phone.** A wide month-by-month sheet scrolls inside its own box, which is fine for detail, but the summary (a narrow sheet, or the first rows and columns) should answer the question at 390px wide without scrolling sideways.
- **A sanity check.** A `Check` row that should be zero (e.g. revenue total minus the sum of its lines, or cash that reconciles), and a quick look at whether the results are plausible (margins, growth that respects capacity, no negative headcount).

## How the sheets work here
- Sheets are `.csv` files in `site/`, shown with column letters and row numbers like any spreadsheet. The first row is the header. A row whose first cell is `Total` is highlighted.
- A cell starting with `=` is a formula, and the stage shows its worked-out value: `+ - * / ^`, comparisons, `&`, cell and range references, and `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `ROUND`, `ROUNDUP`, `ROUNDDOWN`, `ABS`, `IF`, `IFERROR`, `AND`, `OR`, `NOT`. Refer to another sheet in the same folder by its file name without `.csv`: `=assumptions!B3`. Anything else shows as an error.
- **Quote any formula containing a comma**, as CSV requires: `"=IF(B4>0,B4,0)"`.
- Values: `$1,200` (quote it, since it has a comma: `"$1,200"`) is money, `8%` a percent, `1200` a plain number. Results keep the money or percent format of what they're computed from.
- Row and column references count the header as row 1, as you see them on screen.

## Claude's own skills
If `dataviz` is listed, load it before you draw a chart of the answer (on a summary page or in a deck); the sheets themselves stay as above.

## How to work
1. Read the brief and list every input it gives you. Note what's missing; ask with `queue_question` rather than guess anything that changes the answer (use a clearly labelled estimate if you must, and say so).
2. Write `assumptions.csv`, then the model sheet(s), then the summary. Keep each sheet narrow enough to read on screen.
3. `screenshot_site` each sheet (`page: "model.csv"`) and look: any `#REF!`, `#DIV/0!`, `#NAME?` or formula text showing; numbers that look wrong (a jump, a sign flip, a total that doesn't add up); unreadable labels. Change one assumption mentally and trace it through: does it flow? Fix and look again.
4. Your receipt is a number: the answer and where it is ("model.csv row 19: break-even in month 7; check row is 0 in every month").

## Self-check before calling it done
- [ ] Every input is on the assumptions sheet once, with its source; no calculated number is typed in.
- [ ] No error values and no formula text on screen; the check row is zero.
- [ ] The person's question is answered in a labelled place that reads on a phone (390px) as well as a desktop; the phone check is clean.
- [ ] Results are plausible, and every estimate you made is labelled as one.
- [ ] Every standing piece of feedback about this model still holds.
