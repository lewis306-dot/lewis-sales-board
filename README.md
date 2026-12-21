# Lewis Sales Board (Netlify)

Rotating TV sales board for Lewis Ford, Lewis CDJR and Springdale Ford.

**Now:** Muse uploads the Sales Score Board workbook every 2 hours → the site saves it → TVs refresh themselves.
**Later:** a scheduled Tekion API sync posts the same data to the same endpoint, and the board doesn't change.

```
Muse (every 2 h) ──POST xlsx/json──▶ /api/ingest ──▶ Netlify Blobs "sales-board/latest"
                                                              │
TVs: /?key=… ◀── page checks /api/board every 5 min ◀─────────┘
```

## What's in here

| Path | What it does |
|---|---|
| `public/upload.html` | Browser upload page for Muse or a person: token, workbook or JSON, then the result. |
| `public/index.html` | The board. Loads `/api/board`, checks for new data every 5 minutes, and redraws when it changes. Goals and closed days are in the `CONFIG` block at the top of the script. Closed days are Sundays, Dec 24 and Dec 25. The "working days remaining" count and every pace projection go by working days: units so far ÷ working days so far × working days in the month. |
| `netlify/functions/ingest.mjs` | `POST /api/ingest`. Takes the workbook (raw bytes or multipart field `file`) or board JSON, then parses, cleans and saves it. Keeps every upload under `history/`. |
| `netlify/functions/board.mjs` | `GET /api/board` returns the latest data. `GET /api/status` returns when the last upload came in, how old it is, and any parser warnings. |
| `netlify/lib/parse-workbook.mjs` | Reads the workbook: Sales Board sheet columns by header name, plus the Store Goal + Today tables and summary lines. |
| `netlify/lib/sanitize.mjs` | Cuts customers to last names and drops anything the board doesn't show. Gross is never stored. |
| `scripts/parse-local.mjs` | `npm run parse -- path/to/workbook.xlsx` shows what the site would read from a workbook, without uploading it. |

## Setup

### 1. Deploy to Netlify
This repo is connected to its own Netlify site, same as the mount tracker and KPI dashboard. Pushes to `main` deploy automatically, and no build command is needed.

### 2. Add Netlify environment variables
Site configuration > Environment variables:

| Variable | Value |
|---|---|
| `INGEST_TOKEN` | A long random string. Muse sends it with every upload. |
| `BOARD_VIEW_KEY` | A second random string. TV links need it, and the board and its data won't load without it. |
| `SERVICE_PIN` | The 5-digit password for the LFS service board (`/service.html`). Each browser asks once and remembers. Changing it makes every browser ask again. |
| `SERVICE_INGEST_TOKEN` | A long random string sent with every service appointment upload. Changing it also makes every browser ask again. |

Redeploy after adding them. `SERVICE_VIEW_KEY` is no longer used.

### 3. Point the TVs at the board

```
https://YOUR-BOARD-SITE.netlify.app/?key=BOARD_VIEW_KEY
```

Optional additions to the link: `&screen=LFS` starts on one screen, `&sec=30` sets the seconds per screen, and `&pause` stops the rotation.

**iPhone and iPad:** use the same link. On a phone, or an iPad held upright, the board switches to a scrolling layout. The screens become tabs you tap instead of rotating, and each salesperson shows as a card. An iPad in landscape shows the full TV board scaled to fit. Add `&rotate` to the link to make a phone or iPad rotate screens like the TVs. To add it to the home screen, open the link in Safari and tap Share, then Add to Home Screen.

## What Muse sends (every 2 hours)

**From a browser:** open `https://YOUR-BOARD-SITE.netlify.app/upload.html`, enter the upload token, choose the workbook (or paste JSON) and click Upload. The page shows the snapshot time, the salesperson count, total units, and any warnings.

**Straight to the endpoint:** use either option below. Both need the same token.

**A. The workbook (easiest, same file as today)**

```
POST https://<site>.netlify.app/api/ingest
Authorization: Bearer <INGEST_TOKEN>
Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
<body: the .xlsx bytes>
```

```bash
curl -X POST "https://<site>.netlify.app/api/ingest" \
  -H "Authorization: Bearer $INGEST_TOKEN" \
  -H "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" \
  --data-binary @Sales-Score-Board.xlsx
```

The workbook has to keep the current layout:
- Sales Board sheet: the header row starts with `Salesperson`, and columns are found by name, so they can move.
- Title lines give the date range and the snapshot time.
- Store Goal + Today sheet: the store rows, the `Deal #` table, the two `Store | Customer` tables, and the `APPOINTMENTS TODAY…`, `SHOWROOM TRAFFIC…` and `CALLS TODAY…` lines.
- Notes sheet: the `activity totals` and `Videos Sent` lines.

If a summary line is missing, the board falls back to totals from the tables and lists a warning.

**B. JSON (more reliable if Muse can build it)**: `Content-Type: application/json` with this shape:

```json
{
  "asOf": "2026-12-17T17:10:00-06:00",
  "period": { "year": 2026, "month": 12, "day": 17 },
  "snap":   { "deals": "5:10 PM", "calls": "5:20 PM", "videos": "8:20 PM" },
  "stores": { "LFS": {"units":73,"new":41,"used":26,"blank":6}, "LCD": {…}, "SFS": {…} },
  "people": [ { "name":"Nick Caldwell","store":"LFS","units":10,"new":7,"used":3,"blank":0,"trades":3,
                "novNew":8,"novUsed":5,"novTotal":13,"callsOut":0,"callsIn":0,"texts":20,"emails":3,
                "videos":1,"videosMTD":2,"tasks":3,"tasksPct":0.1084 } ],
  "house":  [ same fields, for House / Unassigned / Conversion rows ],
  "sold":   [ {"sp":"Caldwell","store":"LFS","vehicle":"2027 Ford SuperDuty F-350 DRW","customer":"…","stock":"VBA10564","type":"New","trade":"—"} ],
  "appts":  [ {"store":"LCD","customer":"…","sp":"Porter Derrick","status":"Completed","checkIn":"9:58 AM","checkOut":"1:07 PM","vehicle":"…"} ],
  "visits": [ {"store":"LFS","customer":"…","sp":"Atkins","source":"Walk-In","checkIn":"11:47 AM","checkOut":"12:22 PM","status":"Unsold"} ],
  "today": {
    "appts":  {"sched":7,"shown":4,"rate":57.1,"mtdSched":107,"mtdShown":72,"mtdRate":67.3,"byStore":{"LFS":[4,3],"LCD":[2,1],"SFS":[1,0]}},
    "visits": {"total":17,"initial":15,"beback":2,"sold":1,"byStore":{"LFS":12,"LCD":4,"SFS":1},"mtd":325,"mtdSold":70},
    "calls":  {"inTotal":30,"inBy":{"LFS":29,"LCD":1,"SFS":0},"outTotal":82,"outBy":{"LFS":23,"LCD":58,"SFS":1}},
    "texts":326,"emails":104,"tasks":67,
    "videos": {"today":17,"mtd":55,"by":{"LFS":[15,23],"LCD":[1,23],"SFS":[1,9]}}
  }
}
```

The Tekion API sync will post this same JSON later.

**What comes back:** `200 {"ok":true,"asOf":…,"salespeople":37,"units":130,"warnings":[…]}`. On failure: `401` bad token, `415` not an xlsx, `400`/`422` with the reason.

## Is it current?

- **On the TV:** the pill in the header says `UPDATED 5:10 PM` with a green dot. It turns yellow (`DATA DELAYED`) once the data is 2½ hours old and red after 6 hours. The age is measured from the snapshot time, not the upload time, so re-sending an old file won't look fresh.
- **Monitoring:** `GET /api/status?key=<BOARD_VIEW_KEY>` returns `ok:false` when the last upload is more than 150 minutes old.

## Phase 2: Tekion API

Add `netlify/functions/tekion-sync.mjs` as a scheduled function (`export const config = { schedule: "*/15 * * * *" }`). It pulls the same reports, builds the JSON above, and writes it with the same `sanitize()` + `setJSON('latest')` calls. The board and TV URLs stay the same, and Muse is switched off.
