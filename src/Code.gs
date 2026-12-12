/**
 * DESIGN REQUEST AUTO-SENDER
 * ---------------------------------------------------------
 * Watches the "Tasks Tracking" sheet.
 *
 * TASK ID / DATE CREATED (columns A & B):
 *   Stamped by the hourly run (or Send Now) as soon as the row has a designer.
 *
 * SENDING TO THE DESIGNER:
 *   Once a row has a designer assigned AND all mandatory fields
 *   (see MANDATORY_COLUMN_LETTERS) are filled in, the designer gets emailed the
 *   full request (looking up their email in the "REF Designers" sheet).
 * 
 * TASKS TRACKING COLUMNS - WHAT CAN BE EDITED
 *   DON'T EDIT - filled in automatically:
 *     A  Task ID              Created when a designer is assigned
 *     B  Date Created         Timestamp, created together with the Task ID
 *     J  Upload File Name - Editable
 *     K  Upload File Name - For Print
 *     Q  Email Sent           "Sent", "No valid email found" or "Send failed: ...",
 *                             with " — notified yyyy-MM-dd" when the team was alerted.
 *                             Failed rows are retried every hour automatically.
 *                             (to resend a row that's already "Sent", clear this cell)
 *     R  Missing Info Notified
 *                             Record of the last missing-info notice to the team
 *
 *   PROTECTED - pulled in from another sheet; to change, edit it there:
 *     C  Project / Design Name               -> 'New Task Request'
 *     D  SKU                                 -> 'New Task Request'
 *     E  Product Name                        -> 'Product Catalog'
 *     F  Design Type                         -> 'New Task Request'
 *     G  Task Description                    -> 'New Task Request'
 *     H  Required Deliverables               -> 'New Task Request'
 *     I  Additional Links                    -> 'New Task Request'
 *     L  Upload Link                         -> 'REF Designers'
 *     M  Assigned Designer / Agency Contact  -> 'New Task Request'
 *     S  Barcode                             -> 'Product Catalog'
 *     T  Product Size                        -> 'Product Catalog'
 *
 *   EDITABLE - for internal tracking:
 *     N  Task Status          The script also writes "Missing Details" and
 *                             "Sent to Designer" here automatically.
 *     O  Decisions & Notes Log
 *     P  Date Completed
 *
 * TEAM NOTIFICATIONS (all go to TEAM_EMAIL below):
 *   - Missing mandatory fields: notified once per day per row, and again
 *     immediately if the set of missing fields changes.
 *   - No designer assigned at all: only checked when you click
 *     "Design Requests > Send Now" from the menu (not on the hourly
 *     automatic run, since it's normal for new rows to sit without a
 *     designer for a while).
 *   - Designer with no valid email / send failures: logged on the row and emailed
 *     to the team at most once per day per row (again at once if the kind of
 *     failure changes).
 *
 * CANCELLED / ON HOLD:
 *   Rows whose Task Status is "Cancelled" or "On Hold" (see SKIP_STATUSES) are
 *   skipped completely: no Task ID, no designer email, no team alerts.
 *   Change the status back and the row is picked up on the next run.
 *
 * Runs on an hourly time-based trigger for the sending logic — because Tasks
 * Tracking's request fields are populated by formulas (ARRAYFORMULA/VLOOKUP),
 * which other triggers don't reliably catch.
 *
 * SETUP: see README.md
 * 
 */
// ---- CONFIG ----
const TASKS_SHEET_NAME        = 'Tasks Tracking';
const REF_SHEET_NAME          = 'REF Designers';
const DESIGNER_COL_NAME       = 'Assigned Designer / Agency Contact';
const SENT_COL_NAME           = 'Email Sent';
const MISSING_NOTIFY_COL_NAME = 'Missing Info Notified';
const TEAM_EMAIL              = 'team@example.com'; // gets all team-facing notifications
const CC_EMAIL                = ''; // optional. CC'd on the designer email. e.g. 'you@company.com' or 'you@company.com,manager@company.com'

/**  Fixed columns (by letter, in Tasks Tracking) that go into the email body,
*    in this order. Each row's header text (row 1) is used as the label.
*    A - Task ID              G - Description
*    B - Date Created         H - Required Deliverables (optional)
*    C - Project / Design Name I - Additional Links (optional)
*    D - SKU                  J - Upload File Name - Editable
*    E - Product Name         K - Upload File Name - For Print
*    F - Design Type / Task   L - Upload Link (to Dropbox folder)
*                             S - Barcode (optional)
*                             T - Product Size (optional)
*/
const BODY_COLUMN_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L','S','T'];

/** Columns that MUST be filled in before a request can go to the designer.
* If any are empty, the team gets notified instead (once per day) and the
* row is left alone until it's fixed.
*/
const MANDATORY_COLUMN_LETTERS = ['D', 'E', 'F', 'G', 'J', 'K', 'L'];

// Where each mandatory column is filled in on the "New Task Request"
// intake sheet, so the missing-info email can point to the right cell.
const NEW_TASK_REQUEST_SHEET_NAME = 'New Task Request';
const NEW_TASK_REQUEST_URL = 'https://docs.google.com/spreadsheets/d/YOUR_SPREADSHEET_ID/edit';
const NEW_TASK_REQUEST_COLUMN_MAP = {
  'D': 'B', // SKU
  'F': 'C', // Design Type
  'G': 'D', // Task Description
};

// Mandatory columns filled by formulas on Tasks Tracking (don't type in them).
// If one is blank, this explains what to fix at the source.
const DERIVED_FIELD_HINTS = {
  'E': 'make sure the SKU exists in the "Product Catalog" sheet',
  'J': 'built from the SKU, so fill in the SKU (column B) on "New Task Request"',
  'K': 'built from the SKU, so fill in the SKU (column B) on "New Task Request"',
  'L': 'make sure this designer is listed in "REF Designers" with an upload link',
};

const TASK_STATUS_COL_NAME = 'Task Status';

// Rows with one of these Task Statuses are skipped completely (case-insensitive):
// no Task ID, no designer email, no team alerts of any kind.
const SKIP_STATUSES = ['Cancelled', 'On Hold'];

// Appended to the "Email Sent" cell when the team is alerted about a failure,
// e.g. "No valid email found — notified 2026-12-12". Used to limit alerts to once a day.
const FAILURE_NOTIFIED_SEPARATOR = ' — notified ';

/** Columns checked to decide whether a row has any real request content at
* all, vs. being empty spillover from the array formulas pulling in "New
* Task Request" data (those often populate far more rows than have data,
* filling the rest with "").
 */
const CONTENT_CHECK_LETTERS = ['C', 'D', 'E', 'F', 'G','H', 'I', 'J', 'K', 'L', 'M', 'S', 'T'];

// Columns used to build subject lines: "<prefix> – <Task ID> – <SKU> – <Product Name>"
const SUBJECT_COLUMN_LETTERS = { taskId: 'A', sku: 'D', productName: 'E' };

// Task ID format: "D" + yyMMdd + 2-digit daily sequence, e.g. D26082301
const TASK_ID_PREFIX = 'D';

// Static footer appended to every designer email, after the field table.
const PACKAGING_LIBRARY_URL = 'https://www.dropbox.com/YOUR_PACKAGING_LIBRARY_LINK';
const MEDIA_LIBRARY_URL = 'https://www.dropbox.com/YOUR_MEDIA_LIBRARY_LINK';

/**
 * Adds a "Design Requests" menu to the spreadsheet UI. Runs automatically
 * when the sheet is opened.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Design Requests')
    .addItem('Send Now', 'sendNowFromMenu')
    .addToUi();
}

/** Menu items can't pass arguments directly, so this wrapper turns on the
* "also notify about rows with no designer assigned" check, which we only
* want to run when someone deliberately clicks Send Now — not every hour.
*/
function sendNowFromMenu() {
  checkAndSendNewRequests(true);
}

/**
 * Main routine, run by the hourly trigger and by "Send Now".
 * For each request row in Tasks Tracking: stamps a Task ID if a designer is
 * assigned, checks mandatory fields (alerts the team if any are missing),
 * then emails the designer and marks the row as sent.
 *
 * @param {boolean} notifyMissingDesigner  true only from Send Now: also alert
 *   the team about rows with no designer. Anything else counts as false.
 */
function checkAndSendNewRequests(notifyMissingDesigner) {
  notifyMissingDesigner = notifyMissingDesigner === true;
  const ss = SpreadsheetApp.getActive();
  const sheet = ss.getSheetByName(TASKS_SHEET_NAME);
  if (!sheet) throw new Error(`Sheet "${TASKS_SHEET_NAME}" not found`);

  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2) return; // no data rows

  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const data = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  const designerColIdx = headers.indexOf(DESIGNER_COL_NAME);
  const sentColIdx = headers.indexOf(SENT_COL_NAME);
  const notifyColIdx = headers.indexOf(MISSING_NOTIFY_COL_NAME);
  const taskStatusColIdx = headers.indexOf(TASK_STATUS_COL_NAME);

  if (designerColIdx === -1) {
    throw new Error(`Column "${DESIGNER_COL_NAME}" not found. Check CONFIG / sheet headers.`);
  }
  if (sentColIdx === -1) {
    throw new Error(`Column "${SENT_COL_NAME}" not found. Add it in ${TASKS_SHEET_NAME}.`);
  }
  if (notifyColIdx === -1) {
    throw new Error(`Column "${MISSING_NOTIFY_COL_NAME}" not found. Add it in ${TASKS_SHEET_NAME}.`);
  }
  if (taskStatusColIdx === -1) {
    throw new Error(`Column "${TASK_STATUS_COL_NAME}" not found. Check CONFIG / sheet headers.`);
  }

  const designerEmailMap = getDesignerEmailMap_();
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');

  data.forEach((row, i) => {
    const sheetRow = i + 2; // actual row number in the sheet

    // Skip rows with no real content at all — empty array-formula spillover.
    if (isRowEmpty_(row)) return;

    // Skip Cancelled / On Hold rows entirely.
    if (isSkippedStatus_(row[taskStatusColIdx])) return;

    const designerName = row[designerColIdx];

    // No designer assigned at all — only flagged when run from the menu.
    if (isBlank_(designerName)) {
      if (notifyMissingDesigner) {
        notifyTeamAboutMissingDesigner_(sheetRow, row);
      }
      return;
    }

    // Designer is assigned — make sure Task ID / Date Created exist.
    if (isBlank_(row[colLetterToIndex_('A')])) {
      stampTaskIdAndDate_(sheet, sheetRow);
      SpreadsheetApp.flush(); // let J/K recalculate with the new Date Created
      row = sheet.getRange(sheetRow, 1, 1, lastCol).getValues()[0]; // re-read the updated row
    }

    const alreadySent = row[sentColIdx];
    if (alreadySent === 'Sent') return; // already handled

    // Make sure everything the designer needs is actually filled in.
    const missingFields = getMissingMandatoryFields_(headers, row);
    if (missingFields.length > 0) {
      notifyTeamAboutMissingFields_(sheet, sheetRow, notifyColIdx, missingFields, today, row);
      sheet.getRange(sheetRow, taskStatusColIdx + 1).setValue('Missing Details');
      return; // don't send to the designer yet
    }

    // Look up the designer's email.
    const email = designerEmailMap[String(designerName).trim().toLowerCase()];
    if (!email) {
      recordFailureAndAlertTeam_(
        sheet, sheetRow, sentColIdx, alreadySent, today,
        'No valid email found',
        `Design request could not be sent to "${designerName}"`,
        `Row ${sheetRow} in ${TASKS_SHEET_NAME} has designer "${designerName}" with incorrect details in ${REF_SHEET_NAME}. Please make sure the email address for this designer is correct.\n\n` +
        `The script retries every hour. You'll get this alert at most once a day; set Task Status to "Cancelled" or "On Hold" to stop it.`
      );
      return;
    }

    // Everything's ready — send it.
    try {
      sendRequestEmail_(headers, row, email, designerName);
      sheet.getRange(sheetRow, sentColIdx + 1).setValue('Sent');
      sheet.getRange(sheetRow, notifyColIdx + 1).setValue('Solved');
      sheet.getRange(sheetRow, taskStatusColIdx + 1).setValue('Sent to Designer');
    } catch (err) {
      recordFailureAndAlertTeam_(
        sheet, sheetRow, sentColIdx, alreadySent, today,
        'Send failed: ' + err.message,
        `Design request email failed to send — row ${sheetRow}`,
        `Attempted to email ${designerName} (${email}) for row ${sheetRow} in ${TASKS_SHEET_NAME}, but it failed:\n${err.message}\n\n` +
        `The script retries every hour. You'll get this alert at most once a day; set Task Status to "Cancelled" or "On Hold" to stop it.`
      );
    }
  });
}

/** Writes a failure status to the "Email Sent" cell and alerts the team,
* but at most once per calendar day per row. A different kind of failure
* ("No valid email found" vs "Send failed") counts as new and alerts at once.
* The row itself is still retried on every run.
*/
function recordFailureAndAlertTeam_(sheet, sheetRow, sentColIdx, storedValue, today, statusText, subject, body) {
  const cell = sheet.getRange(sheetRow, sentColIdx + 1);
  const stored = String(storedValue || '');
  const sepIdx = stored.lastIndexOf(FAILURE_NOTIFIED_SEPARATOR);
  const storedStatus = sepIdx === -1 ? stored : stored.slice(0, sepIdx);
  const storedDate = sepIdx === -1 ? '' : stored.slice(sepIdx + FAILURE_NOTIFIED_SEPARATOR.length);

  const failureKind = s => s.startsWith('Send failed') ? 'Send failed' : s;
  const sameKind = failureKind(storedStatus) === failureKind(statusText);

  if (sameKind && storedDate === today) {
    cell.setValue(`${statusText}${FAILURE_NOTIFIED_SEPARATOR}${storedDate}`); // already alerted today
    return;
  }

  if (TEAM_EMAIL) MailApp.sendEmail(TEAM_EMAIL, subject, body);
  cell.setValue(`${statusText}${FAILURE_NOTIFIED_SEPARATOR}${today}`);
}

/** Stamps a Task ID + today's date into columns A/B for the given row,
* unless it already has a Task ID. Locked to avoid duplicate IDs if
* triggers overlap.
*/
function stampTaskIdAndDate_(sheet, rowNum) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const taskIdCell = sheet.getRange(rowNum, colLetterToIndex_('A') + 1);
    const existing = taskIdCell.getValue();
    if (!isBlank_(existing)) {
      return { taskId: existing, dateCreated: sheet.getRange(rowNum, colLetterToIndex_('B') + 1).getValue() };
    }

    const dateStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd');
    const prefix = `${TASK_ID_PREFIX}${dateStr}`;
    const lastRow = sheet.getLastRow();
    let maxSeq = 0;
    if (lastRow > 1) {
      const ids = sheet.getRange(2, colLetterToIndex_('A') + 1, lastRow - 1, 1).getValues();
      ids.forEach(r => {
        const val = String(r[0] || '');
        if (val.startsWith(prefix)) {
          const seq = parseInt(val.slice(prefix.length), 10);
          if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
        }
      });
    }

    const taskId = `${prefix}${String(maxSeq + 1).padStart(2, '0')}`;
    const dateCreated = new Date();
    taskIdCell.setValue(taskId);
    sheet.getRange(rowNum, colLetterToIndex_('B') + 1).setValue(dateCreated);
    return { taskId, dateCreated };
  } finally {
    lock.releaseLock();
  }
}

// True if this Task Status means the row should be skipped completely (see SKIP_STATUSES).
function isSkippedStatus_(val) {
  const status = String(val || '').trim().toLowerCase();
  return SKIP_STATUSES.some(s => s.toLowerCase() === status);
}

/** Treats null/undefined/empty-string/whitespace-only cells as blank.
* (Cells fed by array formulas sometimes resolve to a stray space rather
* than a true empty string, which a strict === '' check would miss.)
*/
function isBlank_(val) {
  if (val === null || val === undefined) return true;
  if (val instanceof Date) return false;
  return String(val).trim() === '';
}

// A row counts as "empty" (not a real request yet) if none of the actual content columns have anything in them.
function isRowEmpty_(row) {
  return CONTENT_CHECK_LETTERS.every(letter => isBlank_(row[colLetterToIndex_(letter)]));
}

/** Returns details on any mandatory column that's empty for this row:
* { letter, header, newRequestColumn, hint } — newRequestColumn is undefined
* for fields that aren't part of the New Task Request intake form.
*/
function getMissingMandatoryFields_(headers, row) {
  const missing = [];
  MANDATORY_COLUMN_LETTERS.forEach(letter => {
    const idx = colLetterToIndex_(letter);
    if (isBlank_(row[idx])) {
      missing.push({
        letter: letter,
        header: headers[idx] || `Column ${letter}`,
        newRequestColumn: NEW_TASK_REQUEST_COLUMN_MAP[letter],
        hint: DERIVED_FIELD_HINTS[letter]
      });
    }
  });
  return missing;
}

// Builds "<prefix> – <Task ID> – <SKU> – <Product Name>", omitting any piece that's blank on this row.
function buildSubjectLine_(prefix, row) {
  const taskId = row[colLetterToIndex_(SUBJECT_COLUMN_LETTERS.taskId)];
  const sku = row[colLetterToIndex_(SUBJECT_COLUMN_LETTERS.sku)];
  const productName = row[colLetterToIndex_(SUBJECT_COLUMN_LETTERS.productName)];

  let subject = prefix;
  if (!isBlank_(taskId)) subject += ' – ' + taskId;
  if (!isBlank_(sku)) subject += ' – ' + sku;
  if (!isBlank_(productName)) subject += ' – ' + productName;
  return subject;
}

// Shorter subject just for the missing-info email: no product name, SKU
// gets an explicit "SKU" label since it's just a bare number otherwise.
function buildMissingInfoSubject_(row) {
  const taskId = row[colLetterToIndex_(SUBJECT_COLUMN_LETTERS.taskId)];
  const sku = row[colLetterToIndex_(SUBJECT_COLUMN_LETTERS.sku)];

  let subject = 'Missing Info – New Design Request';
  if (!isBlank_(taskId)) subject += ' – ' + taskId;
  if (!isBlank_(sku)) subject += ' – SKU ' + sku;
  return subject;
}

/** Emails the team about missing mandatory fields — at most once per calendar
* day for the SAME set of missing fields, but immediately again if the set
* changes (e.g. someone fills in a few fields but not all of them).
*/
const NOTIFY_SEPARATOR = ' — missing: ';

function notifyTeamAboutMissingFields_(sheet, sheetRow, notifyColIdx, missingFields, today, row) {
  const notifyCell = sheet.getRange(sheetRow, notifyColIdx + 1);
  const stored = String(notifyCell.getValue() || '');
  const missingKey = missingFields.map(f => f.letter).sort().join(', ');

  const sepIdx = stored.indexOf(NOTIFY_SEPARATOR);
  const storedDate = sepIdx === -1 ? '' : stored.slice(0, sepIdx);
  const storedMissing = sepIdx === -1 ? '' : stored.slice(sepIdx + NOTIFY_SEPARATOR.length);

  if (storedDate === today && storedMissing === missingKey) return; // already told them about exactly this today

  const missingLines = missingFields.map(f => {
    if (f.newRequestColumn) {
      return `- ${f.header} — fill in column ${f.newRequestColumn} on the "${NEW_TASK_REQUEST_SHEET_NAME}" sheet`;
    }
    return `- ${f.header} — ${f.hint || `check column ${f.letter} on "${TASKS_SHEET_NAME}"`}`;
  }).join('\n');

  const missingListHtml = missingFields.map(f => {
    const location = f.newRequestColumn
      ? `fill in column <strong>${f.newRequestColumn}</strong> on "${NEW_TASK_REQUEST_SHEET_NAME}"`
      : (f.hint || `check column ${f.letter} on "${TASKS_SHEET_NAME}"`);
    return `<li style="margin-bottom:6px;"><strong>${f.header}</strong> — ${location}</li>`;
  }).join('');

  const htmlBody = `
    <p>Row <strong>${sheetRow}</strong> in "${TASKS_SHEET_NAME}" has a designer assigned but is missing info required before it can be sent to them:</p>
    <ul style="margin:0 0 16px 20px;padding:0;font-family:Arial,sans-serif;font-size:13px;">
      ${missingListHtml}
    </ul>
    <p style="font-family:Arial,sans-serif;font-size:13px;">
      <strong>Spreadsheet:</strong> <a href="${NEW_TASK_REQUEST_URL}">${NEW_TASK_REQUEST_URL}</a>
    </p>
    <p style="font-family:Arial,sans-serif;font-size:13px;color:#666;">
      Once these are filled in, the request will go out to the designer automatically on the next hourly check.<br>
      You'll get a fresh notice if the list of missing fields changes; otherwise at most once per day.
    </p>
  `;

  MailApp.sendEmail({
    to: TEAM_EMAIL,
    subject: buildMissingInfoSubject_(row),
    body:
      `Row ${sheetRow} in "${TASKS_SHEET_NAME}" has a designer assigned but is missing info required ` +
      `before it can be sent to them:\n\n` +
      missingLines +
      `\n\nSpreadsheet: ${NEW_TASK_REQUEST_URL}\n\n` +
      `Once these are filled in, the request will go out to the designer automatically on the next hourly check.\n` +
      `(You'll get a fresh notice if the list of missing fields changes; otherwise at most once per day.)`,
    htmlBody: htmlBody
  });

  notifyCell.setValue(`${today}${NOTIFY_SEPARATOR}${missingKey}`);
}

// Emails the team about a row with no designer assigned yet. Only called
// when checkAndSendNewRequests is run from the "Send Now" menu item.
function notifyTeamAboutMissingDesigner_(sheetRow, row) {
  MailApp.sendEmail(
    TEAM_EMAIL,
    buildSubjectLine_('No Designer Assigned - New Design Request', row),
    `Row ${sheetRow} in "${TASKS_SHEET_NAME}" doesn't have anyone in "${DESIGNER_COL_NAME}" yet, ` +
    `so it can't be sent out. Assign a designer and it'll be picked up automatically.`
  );
}

function isValidEmail_(email) {
  // Basic but solid format check — catches missing @, missing domain, stray spaces, etc.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim());
}

function getDesignerEmailMap_() {
  const ss = SpreadsheetApp.getActive();
  const refSheet = ss.getSheetByName(REF_SHEET_NAME);
  if (!refSheet) throw new Error(`Sheet "${REF_SHEET_NAME}" not found`);

  const values = refSheet.getDataRange().getValues();
  const headers = values[0];
  const nameIdx = headers.indexOf('Name');
  const emailIdx = headers.indexOf('Email');
  if (nameIdx === -1 || emailIdx === -1) {
    throw new Error(`"${REF_SHEET_NAME}" must have "Name" and "Email" column headers in row 1.`);
  }

  const map = {};
  for (let i = 1; i < values.length; i++) {
    const name = values[i][nameIdx];
    const email = values[i][emailIdx];
    if (!name || !email) continue;
    if (!isValidEmail_(email)) continue; // malformed → treated as "no email found" downstream
    map[String(name).trim().toLowerCase()] = String(email).trim();
  }
  return map;
}

// Converts a column letter ("A", "M", "AA", ...) to a zero-based array index.
function colLetterToIndex_(letter) {
  let col = 0;
  for (let i = 0; i < letter.length; i++) {
    col = col * 26 + (letter.toUpperCase().charCodeAt(i) - 64);
  }
  return col - 1;
}

// Product Size (Col T) is usually just a bare number in ml (e.g. "250").
// If it already has a unit (e.g. "200g"), leave it alone.
function formatProductSize_(val) {
  const str = String(val).trim();
  if (/^\d+(\.\d+)?$/.test(str)) {
    return str + 'ml';
  }
  return str;
}

function sendRequestEmail_(headers, row, toEmail, designerName) {
  const subject = buildSubjectLine_('New Design Request', row);

  let rowsHtml = '';
  let plainLines = [];

  BODY_COLUMN_LETTERS.forEach(letter => {
    const idx = colLetterToIndex_(letter);
    const header = headers[idx];
    const rawVal = row[idx];
    if (!header) return;
    if (isBlank_(rawVal)) return;

    const val = rawVal instanceof Date
      ? Utilities.formatDate(rawVal, Session.getScriptTimeZone(), 'yyyy-MM-dd')
      : (letter === 'T' ? formatProductSize_(rawVal) : rawVal);

    rowsHtml += `<tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:bold;background:#f7f7f7;">${header}</td>` +
                `<td style="padding:6px 10px;border:1px solid #ddd;">${linkify_(val)}</td></tr>`;
    plainLines.push(`${header}: ${val}`);
  });

  const footerHtml = `
    <p>
      <strong>Packaging Library</strong> – <a href="${PACKAGING_LIBRARY_URL}">Folder link</a><br>
      All files can be found under their respective SKU folders, which are named using the SKU and product name.
      Inside each SKU folder, you'll find a Packaging subfolder containing the relevant design and print files.
    </p>
    <p>
      <strong>Media Library</strong> – <a href="${MEDIA_LIBRARY_URL}">Folder link</a><br>
      All files can be found under their respective SKU folders, which are named using the SKU and product name.
      Inside each SKU folder, you'll find Images and Videos subfolders.
    </p>
    <p>If any files are missing in these folders, please let me know and I'll take care of adding these into their proper folders.</p>
  `;

  const plainFooter =
    `Packaging Library - Folder link (${PACKAGING_LIBRARY_URL})\n` +
    `All files can be found under their respective SKU folders, which are named using the SKU and product name. Inside each SKU folder, you'll find a Packaging subfolder containing the relevant design and print files.\n\n` +
    `Media Library - Folder link (${MEDIA_LIBRARY_URL})\n` +
    `All files can be found under their respective SKU folders, which are named using the SKU and product name. Inside each SKU folder, you'll find Images and Videos subfolders\n\n` +
    `If any files are missing in these folders, please let me know and I'll take care of adding these into their proper folders.`;

  const htmlBody = `
    <p>Hi ${designerName},</p>
    <p>A new design request has been assigned to you:</p>
    <table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;">
      ${rowsHtml}
    </table>
    ${footerHtml}
  `;

  const mailOptions = {
    to: toEmail,
    subject: subject,
    body: plainLines.join('\n') + '\n\n' + plainFooter, // plain-text fallback
    htmlBody: htmlBody
  };
  if (CC_EMAIL) mailOptions.cc = CC_EMAIL;

  MailApp.sendEmail(mailOptions);
}

// Turns plain URLs into clickable links inside the HTML email
function linkify_(value) {
  const str = String(value);
  if (/^https?:\/\//i.test(str)) {
    return `<a href="${str}">${str}</a>`;
  }
  return str;
}