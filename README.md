# ContriCalc – Group Expense Splitter

I originally built `contriCalc.c` as a small personal C utility for trips and outings with friends – whenever multiple people paid for different things and we just wanted a quick answer for who needs to pay whom.

A few friends asked if they could use it too without setting up a C compiler, so I ported it into this lightweight, ad-free web app hosted on GitHub Pages.

## What it does

- **Basic & Advanced modes:** Starts in **Basic** mode (one total per person, table style) for fast everyday splits. Switch to **Advanced** mode anytime for separate bills and per-item splits.
- **Minimal-transaction settlement plan:** Matches the biggest creditor and debtor using net balances to keep transfers minimal in practice (at most `n - 1` transactions for `n` people).
- **Built-in math expressions:** Type expressions like `1200+400` or `23+52-5+5*8` directly into amount or custom split inputs, with live evaluated previews and quick operator buttons when main amount fields are focused.
- **Partial group splits:** In Advanced mode, tap a person out of an expense in one click (for example, 4 people on a trip but only 3 shared a cab).
- **Linked `%` ↔ `Amount` custom splits:** Edit a person's percentage and their amount updates live – or edit their exact amount and the percentage updates automatically.
- **Light & dark theme:** Follows your system theme automatically, with a manual toggle in the header.
- **Private (browser-only):** Everything runs locally in your browser with no sign-up, backend, or tracking; entries are saved in `localStorage`.
- **Copy & share image:** One-tap copy of the settlement text for group chats, or share/download a theme-matched summary image card with the ContriCalc logo and footer.

## Files

- `index.html`, `styles.css`, `app.js`, `favicon.png` – Mobile-first responsive web app and icon for GitHub Pages.
- `robots.txt`, `sitemap.xml` – Basic search engine indexing files.
- `contriCalc.c` – The original CLI version I wrote for personal use.

## Bugs & Feedback

Found a bug or have a suggestion? Feel free to open an [Issue on GitHub](https://github.com/0xMukta/Group-Expense-Splitter/issues).

## Author

Made by **Muktadi** – [LinkedIn](https://www.linkedin.com/in/muktadi) · [GitHub Repo](https://github.com/0xMukta/Group-Expense-Splitter) · [Live App](https://0xmukta.github.io/Group-Expense-Splitter/)
