---
name: share-apps
description: Let other people see or edit an app, inside the workspace or outside it, and manage workspace members.
---

# Share apps

Apps are shared, not single dashboards: whoever can open an app sees every dashboard in it. If only one should be shared, put it in an app of its own.

Pick the narrowest that does the job:

| Who | Tool |
| --- | --- |
| One teammate | `share_app_with_member`, view or edit (ids from `get_app_sharing`) |
| Everyone in the workspace | `set_app_access`, view or edit |
| Someone outside, to view this app only | `invite_app_guest` |
| Someone new who should work here | `invite_member`, as viewer, editor or admin |

- `get_app_sharing` shows who can open an app now.
- Letting in someone new, changing a role, removing people and deleting an app need the person's own confirmation: the tool answers with `needs_user`, and nothing happens until they confirm on that page.
- A viewer never builds, whatever an app gives them.
- A guest can't see data from a connection that requires each person's own sign-in.
- There are no public links: everyone signs in.
- Say who will be able to see what before you share.
