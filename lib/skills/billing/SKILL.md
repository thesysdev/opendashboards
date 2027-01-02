---
name: billing
description: Plans, limits and payment. Read it when a tool answers plan_limit, or the user asks about their plan, an invoice or paying.
---

# Billing

Plans are changed only by a person, on their own page. There is no tool for it, and you can't pay, change or cancel a plan for them.

- `plan_limit` means the workspace has reached something its plan allows. Tell the user what was refused, in the error's own words, and give them its `open_url`. Without one, the page is Settings, then Billing: `/w/<workspace id>/settings#billing` on OpenDashboards.
- Only an admin of the workspace can change its plan. If the user isn't one, `get_workspace` lists who is.
- A second workspace usually needs a paid plan: they start one from the workspace menu at the top of the sidebar.
- Don't work around a limit by deleting apps, connections or members. Offer it only as something they could choose.
- When they say they've upgraded, try the call again.
