# Machine and Operator dashboard layouts

Unlock the dashboard and use **Create Layout** to save the current column and
infobox selections and order. Choose **User** for a private layout or **System**
for a shared one. Each dashboard has its own library. Authenticated users at
permission levels 1 through 7 can create and load named layouts.

**Set as my default layout** applies only to the signed-in user and the current
dashboard. A temporary selection lasts for this visit. To clear a default,
select it in **Load Layout**, turn the switch off and load it. The next visit
restores the working copy. Locking and saving edits updates the working copy
and leaves named definitions and defaults intact.

## API and storage

Use `/api/preferences/machine-layouts` or `/api/preferences/operator-layouts`.

- `GET` returns personal and shared layouts plus the user's default reference.
- `POST /user` or `POST /system` accepts `name`, `layout` and `setAsDefault`.
- `POST /load` accepts `scope`, `id` and `setAsDefault`. Send `clearDefault`
  as true with `setAsDefault` false to clear the matching default.
- Omitting `setAsDefault` leaves the default unchanged on these two dashboards.

The snapshot contains `summaryCardOrder`, `summaryCardVisibility`,
`tableColumnOrder` and `tableColumnVisibility`. Responsive hiding, current data,
filters and timeframes stay outside the snapshot. Keep the allowed keys in
`utils/tableDashboardLayouts.js` in sync with each dashboard when adding columns
or infoboxes.

| Dashboard | User and system library | Personal default | Working copy |
| --- | --- | --- | --- |
| Machine | `machineDashboardLayouts` | `defaultMachineDashboardLayout` | `dashboardLayouts.machineDashboard` |
| Operator | `operatorDashboardLayouts` | `defaultOperatorDashboardLayout` | `dashboardLayouts.operatorDashboard` |

Existing preference documents acquire the new fields on first save.
No migration is required.
