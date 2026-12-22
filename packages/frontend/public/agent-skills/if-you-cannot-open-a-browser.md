## If you cannot open a browser

This section is for an agent with no way to open a browser at all. If you have a shell on your user's machine, use the rule in The sequence instead: open each passkey link in their default browser. With no browser, nothing here needs one. Steps 1-3 — account, funding, budget — are links: hand your user the full `<host>/…` URL and ask them to say when it is done. Step 5 is a link only when your run reported one in `approval.url` — otherwise it is the tab they already have open. Then poll `haven_get_agent` until it reads `ready`. Do not route around the sign-in wall — it makes the account theirs, not yours.



---

Next: [If something breaks](/agent-skills/if-something-breaks.md)
