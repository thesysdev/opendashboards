---
name: build-dashboards
description: Create, change, check and fix dashboards. Read it before calling create_dashboard or edit_dashboard, and when the user says something on a dashboard looks wrong.
---

# Build dashboards

You describe a dashboard; OpenDashboards' builder writes it. It explores the data, writes and checks the queries, and picks the charts, layout and filters. Dashboards load their data live every time they open.

## Before you build

- Know the data (skill `explore-data`).
- Pick the app. A dashboard lives in an app, and an app is shared as a whole. Use one that exists for the same subject and audience (`list_apps`); otherwise `create_app` with the connections it needs.
- If the request is vague, pick a sensible scope, build it, and say what you chose. Ask only when two readings would give very different dashboards.

## Write the prompt

The builder sees only your prompt and the data. Put in it:

- who it's for and the questions it should answer, most important first;
- the connection's id, and the tables or events to use;
- what you learned that it could get wrong: which statuses count as revenue, the unit of an amount, the dates the data covers, incomplete first or last periods;
- anything the user asked for by name: a chart type, a breakdown, a filter.

Leave out SQL, exact layouts and colours unless the user gave them. One dashboard answers one set of questions: suggest a second rather than a very long one.

## Build and check

1. `create_dashboard`. If it answers `building`, call `get_build` with its build id until it's `ready` or `failed`. Don't start it again.
2. When it's ready, `view_dashboard` to see it with its data. Look for parts that failed or are empty, and numbers that contradict what you found.
3. Fix what's wrong with one `edit_dashboard` that lists every change, then look once more.
4. Tell the user what it shows, with its link, and anything you left out.

If a build fails, say it didn't work and why. Never describe a change that didn't happen.

## Change one

`get_dashboard_definition` shows how it's made: sections, charts and the query behind each. Read it, then tell `edit_dashboard` what to change and what to keep. Titles and descriptions change with `rename_dashboard`.

## When something looks wrong

1. `view_dashboard` first: it shows what the user sees, with the filters they picked, each chart's data, and which parts failed or are empty and why.
2. Then `get_dashboard_definition` for the query behind that part.
3. Work out which it is: the query is wrong (edit it), the filters leave nothing (say so), the data itself is missing or late (say so), or the connection failed (`test_connection`, skill `connect-sources`).
4. After an edit, `view_dashboard` again before you say it's fixed.
