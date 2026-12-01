# Custom pets and action sets

MCPet packs are plain folders: a sprite atlas plus a `pet.json` manifest. This
guide covers creating a pack from scratch and then adding as many actions as
the atlas allows. For the manifest field reference, see
[Sprite format](../README.md#sprite-format); this page is the walkthrough.

## 1. Create the pack folder

Packs live in `src/renderer/public/pets/<id>/` in the source tree (and are
copied to `out/renderer/pets/` by `npm run build`):

```text
src/renderer/public/pets/
  my-pet/
    pet.json
    spritesheet.png
```

- The folder name and `pet.json` `id` must be identical (case-sensitive).
- Use a lowercase id matching `[a-z0-9][a-z0-9._-]{0,63}`.
- Rebuild (`npm run build` or `npm run deploy`) after adding a pack. In
  `npm run dev`, a new folder appears without a rebuild; right-click → **Pet**
  reads the folder at menu time.

## 2. Prepare the sprite atlas

The atlas is a grid of equal cells. `frame` declares the cell size and grid:

```json
"frame": { "width": 192, "height": 208, "columns": 8, "rows": 9 }
```

Rules enforced by the loader:

- The image must be exactly `columns * width` pixels wide and
  `rows * height` pixels tall. A mismatched atlas makes the pack invalid.
- `columns * rows` must be at most **256** cells.
- PNG, WebP, and SVG are supported. Use transparency for the background.
- Every cell is drawn as-is; there is no automatic trimming or anchoring.

`frame` is optional: it defaults to 192×208, 8 columns, 9 rows, or 8×11 when
`spriteVersionNumber` is 2. For any other grid, declare it explicitly.

### Standard row layout (V1)

With an 8-column atlas and no `animations` field, the first nine rows provide
these actions:

| Row | Action | Frames (first N columns) | Loop |
| --- | --- | --- | --- |
| 0 | `idle` | 6 | yes |
| 1 | `running-right` | 8 | no |
| 2 | `running-left` | 8 | no |
| 3 | `waving` | 4 | no |
| 4 | `jumping` | 5 | no |
| 5 | `failed` | 8 | no |
| 6 | `waiting` | 6 | no |
| 7 | `running` | 6 | no |
| 8 | `review` | 6 | no |

The built-in map assumes **8 columns**. With a different grid width, define
every action you want in `animations`; do not rely on the default rows. Any
custom animation with a standard name overrides that standard action.

## 3. Write `pet.json`

The smallest valid V1 manifest (uses the default 192×208, 8×9 grid):

```json
{
  "id": "my-pet",
  "displayName": "My Pet",
  "description": "A custom pet.",
  "spritesheetPath": "spritesheet.png"
}
```

Required fields:

- `id` — matches the folder name.
- `displayName` — non-empty name shown in the Pet menu.
- `description` — any string (may be empty).
- `spritesheetPath` — a bare filename inside the pack folder; letters,
  digits, dot, underscore, and hyphen only (no directories).
- `frame` — optional, as described above.
- `animations` — optional; omitted means the nine standard rows.
- `spriteVersionNumber` — set `2` for a V2 pack (see [Gaze](#gaze)).

A pack that fails any check is skipped silently: it will not appear in the
menu, and the app falls back to another installed pack.

## 4. Select and test it

- Right-click the pet → **Pet** → choose the new pack, or set `activePetId`
  in the user `config.json` and restart (`defaultPet` in
  `mcpet.config.json` sets the initial active pack for fresh profiles).
- Ask the agent to call `pet_actions`. Each action reports its id, frame
  indices, durations, loop/fallback behavior, and `built_in`.
- Play a custom action with `pet_act` (`action_id`) or `pet_script`
  (`steps[].action_id`).

## 5. Add actions

Every entry in `animations` is an action. The map is merged over the standard
actions, so a pack can add new names, override standard ones, or both.

```json
{
  "animations": {
    "dance": {
      "frames": [32, 33, 34, 35, 36, 24, 25, 26, 27],
      "fps": 8,
      "loop": true
    },
    "celebrate": {
      "frames": [32, 33, 34, 35, 36, 24, 25, 26, 27],
      "fps": 8,
      "loop": false,
      "fallback": "idle"
    },
    "sleep": {
      "frames": [
        { "x": 1, "y": 6 },
        { "x": 5, "y": 6 }
      ],
      "fps": 1,
      "loop": true
    }
  }
}
```

### Animation fields

- `frames` — one or more cells. A cell is either a **global row-major index**
  (`32` = row 4, column 0 on an 8-wide grid) or an object
  `{ "x": column, "y": row }` with zero-based coordinates. The array may be
  at most `columns * rows` entries long.
- `fps` — frames per second, greater than 0 and at most 60; fractional values
  such as `2.5` are allowed. Default `8`. Frame duration is `1000 / fps` ms,
  so an action's natural cycle is `frames.length * 1000 / fps` ms.
- `loop` — default `true`. A non-looping action plays once and then hands off
  to `fallback`. A looping action keeps playing until another action,
  `pet_stop`, or a duration ends it.
- `fallback` — default `"idle"`. It must name an animation the pack provides,
  including any standard action. Chains work: a non-looping action may fall
  back to another non-looping action.

Limits and naming:

- Up to 64 manifest animations (standard actions are added on top).
- Names match `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`.
- Every frame index must be inside `columns * rows`; `{x, y}` cells must be
  inside the grid.

### Where custom actions can be used

| Surface | How |
| --- | --- |
| `pet_actions` | Lists every resolved action, with `built_in: false` for pack additions |
| `pet_act` | `action_id` accepts any resolved action |
| `pet_script` | `steps[].action_id` accepts any resolved action |
| Idle activities | `petActions.idleActivities[].action` |
| Hover reaction | `petActions.hover.action` |
| Sleep schedule | Requires an action named exactly `sleep` |
| `pet_event` | Only the fixed semantic types; see below |

`pet_event`'s `event_type` values map to built-in actions, not arbitrary
names: `thinking`→`review`, `working`/`editing`/`running`→`running`,
`testing`/`waiting`→`waiting`, `waving`→`waving`,
`success`/`celebrating`→`jumping`, `error`→`failed`. To play a custom action,
call `pet_act` or `pet_script` with its action id.

## 6. Get more actions out of the same art

You do not need new cells for every action — reuse cells with different order,
speed, or direction.

**Reverse a cycle** for the opposite direction:

```json
"move-right": { "frames": [8, 9, 10, 11], "fps": 10, "loop": true },
"move-left":  { "frames": [11, 10, 9, 8], "fps": 10, "loop": true }
```

**Ping-pong** a short sequence into a longer loop:

```json
"scan": { "frames": [24, 25, 26, 27, 26, 25], "fps": 6, "loop": true }
```

**Combine cells from several rows** into one compound action:

```json
"celebrate": {
  "frames": [32, 33, 34, 35, 36, 24, 25, 26, 27],
  "fps": 8,
  "loop": false,
  "fallback": "idle"
}
```

**Make speed variants** from the same cells — a slow "think" and a fast
"panic" can share frames:

```json
"think": { "frames": [40, 41, 42, 43], "fps": 2, "loop": true },
"panic": { "frames": [40, 41, 42, 43], "fps": 16, "loop": true }
```

**Hold one pose** as an action:

```json
"alert": {
  "frames": [{ "x": 3, "y": 4 }],
  "fps": 1,
  "loop": false,
  "fallback": "idle"
}
```

**Chain one-shot actions** with `fallback`:

```json
"wave-then-bow": {
  "frames": [{ "x": 4, "y": 2 }, { "x": 5, "y": 2 }, { "x": 6, "y": 2 }],
  "fps": 6,
  "loop": false,
  "fallback": "bow"
},
"bow": {
  "frames": [{ "x": 7, "y": 8 }],
  "fps": 1,
  "loop": false,
  "fallback": "idle"
}
```

Then schedule the results in the project or user config:

```json
"petActions": {
  "hover": { "action": "alert", "delayMs": 1500 },
  "idleActivities": [
    { "action": "dance", "minDelayMs": 600000, "maxDelayMs": 1200000, "when": "present" }
  ]
}
```

## Gaze

Set `"spriteVersionNumber": 2` on an 8-column atlas with at least 11 rows to
enable automatic cursor-following, `pet_look`, and the 16 look-direction
cells:

- Rows 0–8 keep the standard action layout.
- Row 9 columns 0–7 hold the first eight gaze angles, clockwise from up:
  0°, 22.5°, 45°, 67.5°, 90° (right), 112.5°, 135°, 157.5°.
- Row 10 columns 0–7 hold the remaining angles: 180° (down), 202.5°, 225°,
  247.5°, 270° (left), 292.5°, 315°, 337.5°.
- The atlas must still cover the full 8×11 grid exactly.

The Claude pack is a V2 example. Pikachu and the placeholder pack are V1, so
`pet_look` reports unsupported for them.

## Troubleshooting

- **Pack missing from the Pet menu** — folder/id mismatch, unreadable image,
  atlas dimensions that do not match `frame`, an out-of-range frame index, or
  a `fallback` name that does not exist. Fix the manifest and reopen the menu.
- **`pet_act` says unknown action** — call `pet_actions` for the resolved
  list; action names are case-sensitive.
- **Sleep schedule does nothing** — the pack needs an animation named exactly
  `sleep`, and the schedule must be enabled.
- **`pet_look` unsupported** — the pack needs `spriteVersionNumber: 2`, 8
  columns, and at least 11 rows.
- **Changes do not show up** — dev serves the source folder immediately; a
  built app needs `npm run build`/`npm run deploy`.

## Bundled examples

- [`placeholder`](../src/renderer/public/pets/placeholder/pet.json) — the
  minimal manifest, relying entirely on the standard rows.
- [`claude`](../src/renderer/public/pets/claude/pet.json) — V2 with custom
  `move_right`, `move_left`, `wave`, `bounce`, `sad`, `celebrate`, `dance`,
  and `sleep` actions.
- [`pikachu`](../src/renderer/public/pets/pikachu/pet.json) — remaps
  standard rows with `{x, y}` cells to match a non-standard atlas layout.
