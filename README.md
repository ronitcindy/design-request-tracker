# Design Request Tracker

An automated workflow for sending packaging and marketing design requests to designers. It's built on **Google Sheets**, **Google Apps Script** and **AppSheet**.

I built it for a skincare company's in-house design operations. Before it existed, design requests went out by hand over email and chat, and details were often missing. Now each request is entered once and checked for missing information. It gets a unique ID and goes out to the assigned designer automatically, with all the specs, product data and Dropbox links they need.

![Tasks Tracking sheet](docs/screenshots/tasks-tracking.png)
![Email sent to the designer](docs/screenshots/designer-email.png)
---

## What it does

| Step | What happens |
|---|---|
| **1. Intake** | A requester fills in a short form (an AppSheet app on the **New Task Request** sheet): project / design name, SKU, design type, description, deliverables, additional links and designer. |
| **2. Enrichment** | Array formulas pull each request into **Tasks Tracking** and look up the product name, barcode, size and designer upload link from reference sheets. They also generate standard file names (`101_box_2026-03-02_print`). |
| **3. Task ID** | On the next hourly check after a designer is chosen, Apps Script stamps a unique ID (`D` + `yyMMdd` + daily sequence, e.g. `D26030201`) and the creation date. A script lock prevents duplicate IDs. |
| **4. Validation** | An hourly trigger checks mandatory fields. If anything is missing, the team gets an email listing exactly which field is missing and where to fill it in. The row is marked *Missing Details*. |
| **5. Dispatch** | When the request is complete, the designer receives a formatted HTML email with every field and links to the packaging and media libraries. The row is marked *Sent to Designer*. |
| **6. Error handling** | Unknown designers, invalid emails and send failures are logged on the row and reported to the team. |

## Architecture

```
AppSheet form ──► "New Task Request" sheet
                          │  (ARRAYFORMULA / VLOOKUP)
                          ▼
   Product Catalog ─► "Tasks Tracking" ◄─ REF Designers / REF Lists
                          │
              ┌───────────┴───────────┐
     Hourly time trigger        "Send Now" menu
     (stamp ID, validate,       (same, plus flags rows
      send)                      with no designer)
              └───────────┬───────────┘
                          ▼
           MailApp ─► designer email (HTML + plain-text fallback)
                  └─► team alerts (missing info / errors)
```

## Technical highlights

- **Time-driven trigger:** request fields are filled by formulas, which don't fire `onEdit`.
- **No duplicate emails:** the script records what it has done in two columns, `Email Sent` and `Missing Info Notified`. A designer gets each request only once, even though the script checks every hour. If a request has missing details, the team gets at most one reminder a day, plus a new one if the list of missing fields changes.
- **No duplicate Task IDs:** a script lock (`LockService`) makes sure that even if two requests are created at the same moment, each one gets its own unique ID.
- **Ignores empty rows:** the formulas fill hundreds of unused rows with blank-looking values (empty text or stray spaces). The script recognises these as empty and skips them, so they never trigger emails or alerts.

## Repository contents

```
src/Code.gs                                   Apps Script source
template/Design_Request_Tracker_Template.xlsx Sheet structure with demo data
docs/screenshots/                             Screenshots for this README
```

## Setup

1. Upload `template/Design_Request_Tracker_Template.xlsx` to Google Drive and open it as a Google Sheet.
2. Protect the columns in **Tasks Tracking** that people shouldn't type in (protection doesn't carry over from the .xlsx). Go to **Data → Protect sheets and ranges** and protect columns **A–M** and **Q–T**, leaving **N–P** (Task Status, Decisions & Notes Log, Date Completed) editable. Keep yourself as an editor of the protected ranges, because the script runs under your account and writes to columns A, B, Q and R.
3. Don't rename these headers: Tasks Tracking: Assigned Designer / Agency Contact, Task Status, Email Sent, Missing Info Notified. REF Designers: Name, Email, Dropbox Folder Link in columns A–C, in that order.
4. **Extensions → Apps Script**, paste in `src/Code.gs`, then set `TEAM_EMAIL`, `NEW_TASK_REQUEST_URL` and the library links in the CONFIG block. Optionally, set `CC_EMAIL` to copy one or more addresses (comma-separated) on every designer email.
5. **Triggers → Add Trigger:** `checkAndSendNewRequests`, time-driven, every hour.
6. Run `checkAndSendNewRequests` once from the editor to authorize.
7. Optional: connect an AppSheet app to the **New Task Request** sheet for mobile and web intake.


## Tech stack

Google Apps Script (JavaScript V8) · Google Sheets (ARRAYFORMULA, VLOOKUP, data validation) · AppSheet · MailApp · LockService

---

*All names, emails, SKUs and links in this repository are fictional demo data.*