---
name: connect-sources
description: Connect a new data source, or fix one that stopped working or needs a sign-in.
---

# Connect data sources

You never handle credentials. Keys, passwords and sign-ins are typed by the person, on OpenDashboards' own page. If they paste one into the conversation, don't use or repeat it: tell them to enter it on the page, and to replace it if others can read this conversation.

## A new source

1. `list_connections`: it may be there already.
2. `list_sources` for the source's key. A product that isn't listed may have an MCP server: use `mcp`.
3. `connect_source`, with everything you know filled in: a `name`, the `settings` that source lists, and for an MCP server `auth` ("none" for a public one). The person should only have to add the secret, or click once.
   - If a setting is missing and isn't secret (a host, a database name, a property id), ask for it in the conversation first. Don't guess: leave it out if they don't know it, and they can fill it in on the page.
   - Never put a password or key in a setting or an address.
4. It answers with `needs_user`: give the person the link and one line on what's left to do there (type the password, paste the key, sign in, or just press Connect). Don't repeat what's already filled in.
5. When they say they're done, `get_handoff`. When it's `done`, `result.connection` is the new connection's id. Carry on with what they wanted.

Nothing to connect yet? `list_sample_data` and `add_sample_data` let them try it with sample data.

## One that stopped working

- `test_connection` says what's wrong.
- `sign_in_required` or `reauth_required`: `sign_in_to_connection`. If it's someone else's sign-in, shared with the workspace, that person or an admin has to do it.
- A key or password that no longer works: `replace_connection_credential`.
- Can't be reached: the database may block outside connections, or be down. The person has to fix that on their side.

## Good to know

- A connection belongs to a workspace, and its editors and admins can use it. Some require each member to sign in with their own account (`requires_sign_in`): everyone then sees their own data.
- A connection that apps use can't be deleted: delete the apps first.
