# Saved Daily Dashboard layouts

Unlock the Daily Dashboard layout to edit chart order, visibility and the 3×2 or
2×2 grid. **Create Layout** saves a named snapshot to User or System. **Load
Layout** displays a saved snapshot. Both dialogs offer **Set as my default layout**.
Leave it off for a new or different layout to keep the current default.

The next visit, refresh or login restores the named default. If there is no
available default, the dashboard uses the saved working layout, then the system
or built-in layout. To clear a default, select the entry marked **(Default)**,
turn off the toggle and load it. It stays visible until you leave the dashboard.

User layouts belong to the authenticated account. System layouts are shared, but
creating or loading one never changes another user's selected layout. Named layout
operations use the same level-7 permission rule as production screens. Names must
be unique within their scope and owner, ignoring case and normalized whitespace.
Editing a loaded layout and locking saves the working copy without overwriting the
named definition or changing the default. Create a new name to keep another snapshot.

## API

All routes are under `/api/preferences` and require authentication:

- `GET /daily-layouts`: list the user's personal layouts and shared System layouts.
- `POST /daily-layouts/user`: create with `{ name, layout, setAsDefault }`.
- `POST /daily-layouts/system`: create with `{ name, layout, setAsDefault }`.
- `POST /daily-layouts/load`: activate with `{ scope, id, setAsDefault }`.

Send a boolean `setAsDefault` to replace the user's default reference (true) or
keep it unchanged (false). Only a load with `setAsDefault: false` and
`clearDefault: true` clears the matching default. A stale clear returns HTTP 409.
Clients that omit the flag retain the original behavior of saving both the
reference and the working copy. Render the returned `layout.layout` for this visit.

The `layout` contains `gridLayout`, `chartOrder` (chart IDs, including hidden charts),
and `chartVisibility` (boolean flags). Older layouts can omit newly added charts:
the server appends missing charts as hidden without changing the named definition.
Unknown chart IDs and duplicate order entries are rejected. Exactly four charts
must be visible for 2×2 and six for 3×2. Chart-specific comparison and display
switches retain their existing behavior; they are not part of these snapshots.

Definitions live in `dailyDashboardLayouts` on the existing `preferences-user` and
`preferences-system` documents. Selection is stored as `defaultDailyDashboardLayout`
on the user document; the working layout remains at the existing
`dashboardLayouts.experimentalDailyDashboard` key. No migration or database reset
is required. Existing layouts and production-screen preferences are preserved.

Create returns HTTP 409 for duplicate names. If System creation succeeds but
activating it for the creator fails, HTTP 503 includes `createdLayoutRef`; retry
using the load endpoint rather than creating the same definition again.
