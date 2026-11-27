// ===== 1. SAMPLE DATA =====
// All names and prices are fictional (demo only).
const packages = [
  { id: 1, name: "Pork Only",     price: 299, desc: "Pork belly, pork collar, side dishes.", img: "images/pork.jpg" },
  { id: 2, name: "Pork and Beef", price: 399, desc: "Pork and beef cuts, rice, side dishes.", img: "images/porkbeef.jpg" },
  { id: 3, name: "Unli Samgyup",  price: 499, desc: "Unlimited meat, rice, and drinks.",     img: "images/unli.jpg" }
];

// Which statuses a record can move to (one way only)
const nextStatus = {
  Waiting: ["Seated", "Cancelled"],
  Seated: ["Completed", "Cancelled"],
  Completed: [],
  Cancelled: []
};

// Sample tables of the restaurant (name and number of seats)
const tables = [
  { name: "T1", seats: 4 }, { name: "T2", seats: 4 }, { name: "T3", seats: 4 }, { name: "T4", seats: 4 },
  { name: "T5", seats: 6 }, { name: "T6", seats: 6 },
  { name: "T7", seats: 10 }
];

const STORAGE_KEY = "sgQueue";      // saved records
const COUNTER_KEY = "sgCounter";    // last queue number used (so numbers never repeat)

let queue = [];        // all saved queue records
let editingRef = null; // queue number being edited (null = creating a new record)
let toastTimer = null;

// ===== 2. SMALL HELPERS =====
const $ = id => document.getElementById(id);

// A table is "taken" when a group with status Seated is using it
function isTaken(tableName) {
  return queue.some(q => q.status === "Seated" && q.table === tableName);
}
// Tables that are free AND big enough for the guests
function freeTables(guests) {
  return tables.filter(t => t.seats >= guests && !isTaken(t.name));
}
const waitingGroups = () => queue.filter(q => q.status === "Waiting");

// Message box: shows text for 3 seconds. ok = true is green, false is red.
function say(text, ok) {
  const box = $("msg");
  clearTimeout(toastTimer);               // restart the timer if another message arrives
  box.textContent = text;
  box.className = ok ? "ok" : "bad";
  box.style.display = "block";
  toastTimer = setTimeout(() => { box.style.display = "none"; }, 3000);
}
// Makes user text safe before putting it in the page (stops typed HTML from running)
function safe(t) {
  return String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// ===== 3. LOCAL STORAGE =====
// Loads records and repairs/drops anything that looks wrong, so bad data cannot crash the page.
function loadQueue() {
  let data = [];
  try { data = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch (e) { data = []; }
  if (!Array.isArray(data)) data = [];

  const seenRefs = new Set();
  const usedTables = new Set();
  queue = [];
  for (const q of data) {
    const ok = q && typeof q === "object" &&
      typeof q.ref === "string" && /^S-\d{3,}$/.test(q.ref) && !seenRefs.has(q.ref) &&
      typeof q.name === "string" && nextStatus[q.status] &&
      Number.isInteger(q.guests) && q.guests >= 1 && q.guests <= 10 &&
      typeof q.total === "number" && isFinite(q.total);
    if (!ok) continue;                       // skip damaged or duplicate record
    seenRefs.add(q.ref);
    const rec = {
      ref: q.ref, name: q.name, phone: String(q.phone || ""), guests: q.guests,
      pkg: String(q.pkg || ""), total: q.total, status: q.status, date: String(q.date || "")
    };
    if (q.status === "Seated" || q.status === "Completed") {
      const t = tables.find(item => item.name === q.table);
      if (t) rec.table = t.name;
    }
    if (rec.status === "Seated") {
      // A seated group must have a valid table that nobody else is using
      if (!rec.table || usedTables.has(rec.table)) { rec.status = "Waiting"; delete rec.table; }
      else usedTables.add(rec.table);
    }
    queue.push(rec);
  }
}
function saveQueue() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));  // array -> text
  } catch (e) {
    say("Could not save. Browser storage may be blocked.", false);
  }
}
// Makes the next unique queue number like S-001, S-002 (never reused, even after deleting)
function newQueueNumber() {
  let n = 0;
  try { n = parseInt(localStorage.getItem(COUNTER_KEY), 10) || 0; } catch (e) {}
  for (const q of queue) n = Math.max(n, parseInt(q.ref.slice(2), 10) || 0);
  n = n + 1;
  try { localStorage.setItem(COUNTER_KEY, n); } catch (e) {}
  return "S-" + String(n).padStart(3, "0");  // padStart adds zeros: 1 -> 001
}

// ===== 4. SHOW PACKAGES =====
function showPackages() {
  let html = "";
  let options = '<option value="">-- Choose a package --</option>';
  for (const p of packages) {
    html += `<div class="card">
      <img src="${p.img}" alt="Illustration for ${p.name}" width="300" height="200" loading="lazy">
      <h3>${p.name}</h3>
      <p class="price">PHP ${p.price} / person</p>
      <p>${p.desc}</p>
      <button type="button" data-action="choose" data-id="${p.id}">Choose ${p.name}</button>
    </div>`;
    options += `<option value="${p.id}">${p.name} - PHP ${p.price}</option>`;
  }
  $("packageList").innerHTML = html;
  $("pkg").innerHTML = options;
}
function choosePackage(id) {
  if (editingRef) stopEditing();
  $("pkg").value = id;                          // select it in the form
  $("join").scrollIntoView();                   // jump to the form
  $("custName").focus({ preventScroll: true });
}

// ===== 5. FORM: VALIDATE + CREATE / UPDATE QUEUE NUMBER =====
const errorIds = { custName: "nameError", custPhone: "phoneError", guests: "guestError", pkg: "pkgError" };

function setError(fieldId, text) {
  $(errorIds[fieldId]).textContent = text;
  $(fieldId).setAttribute("aria-invalid", "true");
}
function clearErrors() {
  for (const fieldId in errorIds) {
    $(errorIds[fieldId]).textContent = "";
    $(fieldId).removeAttribute("aria-invalid");
  }
}

// Returns { values } if everything is valid, or { errors: [[fieldId, message], ...] }
function validateForm() {
  const name = $("custName").value.trim();
  const phone = $("custPhone").value.trim();
  const guestText = $("guests").value.trim();
  const guests = Number(guestText);
  const pkgId = $("pkg").value;
  const errors = [];

  if (name === "") errors.push(["custName", "Please enter your name."]);
  else if (name.length < 2) errors.push(["custName", "Name must be at least 2 characters."]);
  else if (!/^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ .'\-]*$/.test(name)) errors.push(["custName", "Name can only use letters, spaces, . ' and -."]);

  if (phone === "") errors.push(["custPhone", "Please enter your phone number."]);
  else if (!/^\d+$/.test(phone)) errors.push(["custPhone", "Phone must contain digits only (no spaces or letters)."]);
  else if (phone.length !== 11) errors.push(["custPhone", "Phone must be exactly 11 digits."]);
  else if (!phone.startsWith("09")) errors.push(["custPhone", "Phone must start with 09."]);
  // Business rule: no two Waiting entries with the same phone (ignore the record being edited)
  else if (queue.some(q => q.phone === phone && q.status === "Waiting" && q.ref !== editingRef)) {
    errors.push(["custPhone", "This phone number is already waiting in the queue."]);
  }

  // Business rule: guests must be a whole number from 1 to 10
  if (guestText === "") errors.push(["guests", "Please enter the number of guests."]);
  else if (!Number.isInteger(guests)) errors.push(["guests", "Guests must be a whole number (no decimals)."]);
  else if (guests < 1 || guests > 10) errors.push(["guests", "Guests must be from 1 to 10."]);

  const pkg = packages.find(p => String(p.id) === pkgId);
  if (!pkg) errors.push(["pkg", "Please choose a package."]);

  if (errors.length) return { errors };
  return { values: { name, phone, guests, pkg } };
}

$("queueForm").addEventListener("submit", function (e) {
  e.preventDefault();  // stop page reload
  clearErrors();
  const result = validateForm();
  if (result.errors) {
    for (const [fieldId, text] of result.errors) setError(fieldId, text);
    $(result.errors[0][0]).focus();          // move focus to the first problem
    say("Please fix the errors in the form.", false);
    return;
  }
  const { name, phone, guests, pkg } = result.values;

  if (editingRef) {
    // UPDATE an existing Waiting record (queue number and status stay the same)
    const rec = queue.find(q => q.ref === editingRef);
    if (!rec || rec.status !== "Waiting") { stopEditing(); say("That record can no longer be edited.", false); refreshAll(); return; }
    rec.name = name; rec.phone = phone; rec.guests = guests;
    rec.pkg = pkg.name; rec.total = pkg.price * guests;
    saveQueue();
    showSummary(rec, "Your details were updated.");
    stopEditing();
    refreshAll();
    say(rec.ref + " updated.", true);
    return;
  }

  // CREATE a new record
  const record = {
    ref: newQueueNumber(), name, phone, guests,
    pkg: pkg.name,
    total: pkg.price * guests,   // estimated total (simulated)
    status: "Waiting",
    date: new Date().toLocaleString()
  };
  queue.push(record);
  saveQueue();
  showSummary(record, "You are in the queue!");
  resetForm();
  refreshAll();
  say("Queue number " + record.ref + " created!", true);
});

function resetForm() {
  $("queueForm").reset();
  $("guests").value = 2;
  clearErrors();
}

// Edit mode: load a Waiting record into the form
function startEditing(ref) {
  const q = queue.find(item => item.ref === ref);
  if (!q || q.status !== "Waiting") { say("Only groups that are still waiting can be edited.", false); return; }
  editingRef = ref;
  clearErrors();
  $("custName").value = q.name;
  $("custPhone").value = q.phone;
  $("guests").value = q.guests;
  const pkg = packages.find(p => p.name === q.pkg);
  $("pkg").value = pkg ? pkg.id : "";
  $("formHeading").textContent = "Edit queue " + ref;
  $("submitBtn").textContent = "Save Changes";
  $("cancelEdit").hidden = false;
  $("join").scrollIntoView();
  $("custName").focus({ preventScroll: true });
}
function stopEditing() {
  editingRef = null;
  resetForm();
  $("formHeading").textContent = "New queue request";
  $("submitBtn").textContent = "Get Queue Number";
  $("cancelEdit").hidden = true;
}
$("cancelEdit").addEventListener("click", function () { stopEditing(); say("Editing cancelled.", true); });

// ===== 6. CONFIRMATION =====
function showSummary(r, title) {
  const place = waitingGroups().findIndex(q => q.ref === r.ref);  // groups before this one
  const ahead = place < 0 ? 0 : place;
  const box = $("summary");
  box.innerHTML = `<h3>${safe(title)}</h3>
    <p>Queue number: <b>${safe(r.ref)}</b></p>
    <p>Name: ${safe(r.name)} | Phone: ${safe(r.phone)}</p>
    <p>Guests: ${r.guests} | Package: ${safe(r.pkg)}</p>
    <p>Estimated total: PHP ${r.total} (simulated)</p>
    <p>Status: ${safe(r.status)} | Groups ahead: ${ahead}</p>
    <p class="note">Saved on ${safe(r.date)}</p>`;
  box.hidden = false;
  $("ticketHint").hidden = true;
}

// ===== 7. QUEUE STATUS SCREEN =====
// One function refreshes every part of the screen
function refreshAll() {
  showCounts();
  showTables();
  showWaiting();
  showSeated();
  showHistory();
}

function showCounts() {
  const waiting = waitingGroups().length;
  const seated = queue.filter(q => q.status === "Seated").map(q => q.ref);
  $("waitCount").textContent = waiting;
  $("seatedList").textContent = seated.length ? seated.join(", ") : "None";
  $("homeWait").textContent = waiting;
  $("homeFree").textContent = tables.filter(t => !isTaken(t.name)).length;
}

// Part 1: cards for groups that are Waiting
function showWaiting() {
  let html = "";
  waitingGroups().forEach(function (q, i) {   // i = place in line (0 is first)
    const free = freeTables(q.guests);        // free tables that fit this group
    let seatPart = "";
    if (free.length === 0) {
      seatPart = `<p class="note">No free table for ${q.guests} guests yet.</p>`;
    } else {
      seatPart = `<label for="tbl${safe(q.ref)}">Choose table:</label>
        <select id="tbl${safe(q.ref)}">`;
      for (const t of free) seatPart += `<option value="${t.name}">${t.name} (${t.seats} seats)</option>`;
      seatPart += `</select><br><button type="button" data-action="seat" data-ref="${safe(q.ref)}">Seat Group</button>`;
    }
    html += `<div class="qcard">
      <h4>#${i + 1} in line: ${safe(q.ref)}</h4>
      <p>${safe(q.name)} | ${q.guests} guests | ${safe(q.pkg)}</p>
      ${seatPart}
      <button type="button" class="outline" data-action="edit" data-ref="${safe(q.ref)}">Edit</button>
      <button type="button" class="danger" data-action="cancel" data-ref="${safe(q.ref)}">Cancel Queue</button>
    </div>`;
  });
  $("waitingList").innerHTML = html || '<p class="note">Nobody is waiting.</p>';
}

// Part 2: cards for groups that are Seated
function showSeated() {
  let html = "";
  for (const q of queue.filter(item => item.status === "Seated")) {
    html += `<div class="qcard">
      <h4>${safe(q.ref)} at table ${safe(q.table)}</h4>
      <p>${safe(q.name)} | ${q.guests} guests</p>
      <button type="button" data-action="done" data-ref="${safe(q.ref)}">Mark Done</button>
      <button type="button" class="danger" data-action="cancel" data-ref="${safe(q.ref)}">Cancel Queue</button>
    </div>`;
  }
  $("seatedNow").innerHTML = html || '<p class="note">No group is seated right now.</p>';
}

// Part 3: table of all records (search + filter), with Edit (Waiting only) and Delete
function showHistory() {
  const search = $("searchBox").value.trim().toLowerCase();
  const filter = $("statusFilter").value;
  const result = queue.filter(function (q) {
    const text = q.name.toLowerCase().includes(search) || q.ref.toLowerCase().includes(search) || q.phone.includes(search);
    return text && (filter === "All" || q.status === filter);
  });
  let html = "";
  for (const q of result) {
    const edit = q.status === "Waiting"
      ? `<button type="button" class="small outline" data-action="edit" data-ref="${safe(q.ref)}">Edit</button>` : "";
    html += `<tr>
      <td>${safe(q.ref)}</td><td>${safe(q.name)}</td><td>${safe(q.phone)}</td><td>${q.guests}</td><td>${safe(q.pkg)}</td>
      <td>PHP ${q.total}</td><td>${q.table ? safe(q.table) : "-"}</td>
      <td><span class="badge ${q.status}">${q.status}</span></td>
      <td>${safe(q.date)}</td>
      <td class="actions">${edit}<button type="button" class="small danger" data-action="delete" data-ref="${safe(q.ref)}">Delete</button></td>
    </tr>`;
  }
  $("recordsBody").innerHTML = html;
  const msg = $("emptyMsg");
  if (queue.length === 0) msg.textContent = "No queue records yet. Join the queue to create one.";
  else if (result.length === 0) msg.textContent = "No records match your search or filter.";
  else msg.textContent = "";
}

function changeStatus(ref, newStatus, tableName) {
  const q = queue.find(item => item.ref === ref);
  if (!q || !nextStatus[q.status].includes(newStatus)) return;  // rule: only allowed moves
  if (newStatus === "Seated") {
    // Rules: table must exist, fit the guests, and not be taken
    const t = tables.find(item => item.name === tableName);
    if (!t) { say("Please choose a table.", false); return; }
    if (t.seats < q.guests) { say(t.name + " is too small for " + q.guests + " guests.", false); return; }
    if (isTaken(t.name)) { say(t.name + " is already taken.", false); return; }
    q.table = t.name;   // save the table in the record
  }
  if (newStatus === "Cancelled" && !confirm("Cancel queue number " + ref + "?")) return;
  if (editingRef === ref) stopEditing();      // a record that left Waiting cannot stay in edit mode
  q.status = newStatus;
  saveQueue();
  refreshAll();
  say(ref + " is now " + newStatus + (newStatus === "Seated" ? " at " + q.table : "") + ".", true);
}

// Called by the Seat button: reads the chosen table from the dropdown
function seatGroup(ref) {
  const select = $("tbl" + ref);
  changeStatus(ref, "Seated", select ? select.value : "");
}

// Shows every table as Free or Taken (text + color, not color alone)
function showTables() {
  let html = "";
  for (const t of tables) {
    const user = queue.find(q => q.status === "Seated" && q.table === t.name);
    html += `<div class="tbox ${user ? "busy" : "free"}">
      <b>${t.name}</b> <small>${t.seats} seats</small><br>${user ? "Taken: " + safe(user.ref) : "Free"}</div>`;
  }
  $("tableBoard").innerHTML = html;
}

function deleteRecord(ref) {
  // confirm() shows OK/Cancel and returns true if OK is clicked
  if (confirm("Delete " + ref + "? This cannot be undone.")) {
    if (editingRef === ref) stopEditing();
    queue = queue.filter(q => q.ref !== ref);  // keep everything except this one
    saveQueue();
    refreshAll();
    say(ref + " deleted.", true);
  }
}

// Download all records as a JSON file (optional export feature)
function exportJson() {
  if (queue.length === 0) { say("No records to export yet.", false); return; }
  const blob = new Blob([JSON.stringify(queue, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "queue-records.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
  say("Exported " + queue.length + " record(s).", true);
}

// ===== 8. EVENTS =====
// One click listener for every button made by JavaScript (event delegation)
document.addEventListener("click", function (e) {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const ref = btn.dataset.ref;
  switch (btn.dataset.action) {
    case "choose": choosePackage(btn.dataset.id); break;
    case "seat":   seatGroup(ref); break;
    case "done":   changeStatus(ref, "Completed"); break;
    case "cancel": changeStatus(ref, "Cancelled"); break;
    case "edit":   startEditing(ref); break;
    case "delete": deleteRecord(ref); break;
  }
});

// "Call Next" seats the first waiting group at the first free table that fits
$("callNext").addEventListener("click", function () {
  const next = waitingGroups()[0];
  if (!next) { say("No groups are waiting.", false); return; }
  const free = freeTables(next.guests);
  if (free.length === 0) { say("No free table for " + next.ref + " (" + next.guests + " guests) yet.", false); return; }
  changeStatus(next.ref, "Seated", free[0].name);
});

$("searchBox").addEventListener("input", showHistory);
$("statusFilter").addEventListener("change", showHistory);
$("exportBtn").addEventListener("click", exportJson);

// ===== 9. START =====
loadQueue();
showPackages();
refreshAll();
