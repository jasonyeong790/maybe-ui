# maybe-ui

Shared desktop-style web shell for **Maybe OS**. Both the personal build
(`maybe-personal`, formerly jason-manager) and the business build
(`maybe-newdi`, formerly newdi-manager) mount this as a **git submodule** and
render the same chrome; each supplies its own app list and feature plugins.

This repo is UI only — no server, no secrets. It is consumed as static files
embedded into each manager's single-file `.exe` at build time.

## Files

| File | What |
|------|------|
| `shell.css` | Common chrome only: header tabs, desktop tile grid, panels, log viewer, the alerts bell. No feature CSS (`.sh-*`, `.net-*`, `.contract-*` …) — that stays with each repo. |
| `shell.js` | The shell runtime. Exposes the global `Maybe` object: routing, the 3s poll loop, tile/section rendering, the alerts bell, and a plugin registry. |
| `demo/index.html` | Standalone preview with mock data — open it in a browser to see the shell without a backend. |

## How a repo uses it

The host page defines `window.MaybeConfig` **before** loading `shell.js`, then
calls `Maybe.start()`:

```html
<link rel="stylesheet" href="maybe-ui/shell.css">
<link rel="stylesheet" href="features.css">   <!-- this repo's feature CSS -->
<header> … <nav id="nav"></nav> <a id="bell">…</a> </header>
<main id="main"></main><div id="toast"></div>
<script>
  window.MaybeConfig = {
    title: '메이비',
    appsUrl: '/api/apps',
    greetingSub: '앱을 누르면 켜지며 열려요',
    appIcons: { home: { g: ['#0ea371', '#34d399'], svg: '<svg …>' }, /* … */ },
    routeAlias: id => (id === 'net' || id === 'https' || id === 'wifi') ? 'settings' : null,
    alertAddHtml: alApp => (alApp === 'all' || alApp === 'home') ? todoFormHtml() : '',
    plugins: [ /* feature plugins, see below */ ],
  };
</script>
<script src="maybe-ui/shell.js"></script>
<script src="features/share.js"></script>   <!-- registers its plugin -->
<script>Maybe.start();</script>
```

## `MaybeConfig`

| Key | Required | Meaning |
|-----|----------|---------|
| `title` | yes | Shown in `<title>` and connection toasts. |
| `appsUrl` | no (`/api/apps`) | App-list endpoint. |
| `greetingSub` | no | Sub-line under the desktop greeting. |
| `appIcons` | no | `{ id: { g:[c1,c2], svg } }` tile icons, keyed by app id. |
| `routeAlias(id)` | no | Remap a legacy URL segment to a real tab id, else return falsy. |
| `alertAddHtml(alApp)` | no | Extra "add a to-do" form appended in the alerts view. |
| `plugins` | no | Feature plugins (can also be added later with `Maybe.register`). |

A `--logo-img` CSS variable sets the header logo; define it per repo
(`:root { --logo-img: url("data:image/svg+xml,…"); }`) so personal (autumn) and
business (blue) keep their own mark.

## Plugin shape

Every field but `id` is optional.

| Field | Meaning |
|-------|---------|
| `id` | Tab/section id. The section is `#s-<id>`. |
| `navSide` | `'left'` (default) or `'right'` of the app tabs. |
| `navHtml()` | Returns a header `<a data-id="<id>">` tab. |
| `sectionHtml()` | Returns the inner HTML of `<section id="s-<id>">`. |
| `onOpen()` | Called each time the section is routed to. Wire the section's own listeners here (idempotent). |
| `onClick(e)` | Delegated click handler bound to the plugin's `<section>`. |
| `deskTile()` | Returns an extra tile for the desktop grid. |
| `init()` | Called once, right after the shell builds. |
| `onAlertGo(rest)` | An alert's "보기 →" link targets this plugin (`/<id><rest>`); runs right before routing to it. |

Plugins call back through the exposed surface:
`Maybe.$`, `Maybe.esc`, `Maybe.H`, `Maybe.toast`, `Maybe.go`, `Maybe.poll`,
`Maybe.apps`, `Maybe.cur`, `Maybe.subPath`, `Maybe.view`, `Maybe.showView`,
`Maybe.loadLog`, `Maybe.register`, `Maybe.start`.

## Backend contract

The shell expects the host server to answer:

- `GET  {appsUrl}` → `[{ id, name, project, detail, on, off, installed, running,
  canStart, canStop, embed, logs:[{key,label,live}], extras:[{key,label,whenRunning?}] }]`
  — an extra is a tile button; it is shown only while the app runs unless `whenRunning: false`
- `GET  /api/apps/{id}/logs/{key}` → log text
- `POST /api/apps/{id}/{start|stop|<extra key>}` → `{ ok, message? }`
- `GET  /api/alerts?all=1` → `{ ok, alerts:[…], sources:[{app,name,ok,message}] }`
- `POST /api/alerts/dismiss` · `POST /api/alerts/note`
