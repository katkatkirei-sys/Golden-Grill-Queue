// Automated test run (Playwright). Usage: node tests/run_tests.js [chromium|chrome]
// Writes results to tests/results-<browser>.json and screenshots to /screenshots (chromium only).
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const browserName = process.argv[2] || 'chromium';
const url = 'file://' + path.resolve(__dirname, '..', 'index.html');
const shotDir = path.resolve(__dirname, '..', 'screenshots');
const results = [];
const consoleErrors = [];
const failedRequests = [];

function check(id, area, name, expected, actual, pass) {
  results.push({ id, area, name, expected, actual, pass });
  console.log((pass ? 'PASS' : 'FAIL') + ' #' + id + ' ' + name + ' -> ' + actual);
}

(async () => {
  const browser = await chromium.launch(browserName === 'chrome' ? { channel: 'chrome' } : {});
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  let nextDialog = 'accept';
  page.on('dialog', d => { nextDialog === 'accept' ? d.accept() : d.dismiss(); });
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
  page.on('requestfailed', r => failedRequests.push(r.url()));
  page.on('response', r => { if (r.status() >= 400) failedRequests.push(r.status() + ' ' + r.url()); });

  const shot = async (name, opts = {}) => { if (browserName === 'chromium') await page.screenshot({ path: path.join(shotDir, name + '.png'), ...opts }); };
  const txt = sel => page.locator(sel).innerText();
  const fill = async (name, phone, guests, pkg) => {
    await page.fill('#custName', name); await page.fill('#custPhone', phone);
    await page.fill('#guests', String(guests)); await page.selectOption('#pkg', String(pkg));
  };
  const submit = () => page.click('#submitBtn');

  await page.goto(url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  // 1. Core workflow (choose package -> form -> ticket)
  await page.click('button[data-action=choose][data-id="2"]');
  check(1, 'Workflow', 'Choose package pre-selects it in the form', 'Package select = 2', 'select=' + await page.inputValue('#pkg'), await page.inputValue('#pkg') === '2');
  await shot('01-home-desktop', { fullPage: false });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot('01-home-desktop');
  await page.fill('#custName', 'Juan Dela Cruz'); await page.fill('#custPhone', '09171234567'); await page.fill('#guests', '4');
  await submit();
  let ticket = await txt('#summary');
  check(2, 'Workflow', 'Submit valid form shows ticket with S-001, details, status, total', 'S-001, Waiting, PHP 1596', ticket.replace(/\n/g, ' | '),
    ticket.includes('S-001') && ticket.includes('Waiting') && ticket.includes('PHP 1596') && ticket.includes('Juan Dela Cruz'));
  await shot('03-ticket-desktop');

  // 3-8 Validation
  await page.click('#submitBtn');
  const errs = [await txt('#nameError'), await txt('#phoneError'), await txt('#pkgError')];
  check(3, 'Validation', 'Submit empty form', 'Error under name, phone, package', errs.join(' | '), errs.every(e => e.length > 0));
  await shot('02-validation-errors-desktop');
  await fill('Ana', '123', 2, 1); await submit();
  check(4, 'Validation', 'Phone "123"', '"Phone must be exactly 11 digits."', await txt('#phoneError'), (await txt('#phoneError')) === 'Phone must be exactly 11 digits.');
  await fill('Ana', '08123456789', 2, 1); await submit();
  check(5, 'Validation', 'Phone not starting with 09', '"Phone must start with 09."', await txt('#phoneError'), (await txt('#phoneError')) === 'Phone must start with 09.');
  await fill('Ana', '0917abc4567', 2, 1); await submit();
  check(6, 'Validation', 'Phone with letters', 'digits-only error', await txt('#phoneError'), (await txt('#phoneError')).includes('digits only'));
  const gOut = [];
  for (const g of ['0', '11', '2.5', '']) { await fill('Ana', '09181234567', g, 1); await page.fill('#guests', g); await submit(); gOut.push(g + '=>' + await txt('#guestError')); }
  check(7, 'Validation', 'Guests 0, 11, 2.5, empty', 'Guests error each time', gOut.join(' ; '), gOut.every(x => x.split('=>')[1].length > 0));
  await fill('A1<b>', '09181234567', 2, 1); await submit();
  check(8, 'Validation', 'Invalid name "A1<b>"', 'Name error', await txt('#nameError'), (await txt('#nameError')).length > 0);
  check(9, 'Validation', 'Count of saved records after all invalid attempts', '1 record only', String(await page.evaluate(() => JSON.parse(localStorage.sgQueue).length)), (await page.evaluate(() => JSON.parse(localStorage.sgQueue).length)) === 1);

  // 10 Duplicate phone while Waiting
  await fill('Another Person', '09171234567', 2, 1); await submit();
  check(10, 'Business rule', 'Same phone twice while Waiting', 'Duplicate-phone error', await txt('#phoneError'), (await txt('#phoneError')).includes('already waiting'));

  // add more records for later tests
  await fill('Maria Santos', '09281234567', 2, 1); await submit();
  await fill('Pedro Reyes', '09391234567', 6, 3); await submit();
  await fill('Lea Cruz', '09451234567', 10, 3); await submit();
  check(11, 'Business rule', 'Queue numbers are sequential and unique', 'S-001..S-004', (await page.evaluate(() => JSON.parse(localStorage.sgQueue).map(q => q.ref))).join(','),
    (await page.evaluate(() => JSON.parse(localStorage.sgQueue).map(q => q.ref))).join(',') === 'S-001,S-002,S-003,S-004');

  // 12 XSS-safe output
  await fill('Tom <img src=x onerror=alert(1)>', '09501234567', 2, 1); await submit();
  check(12, 'Validation', 'HTML typed in the name field', 'Rejected (letters only) - nothing injected', await txt('#nameError'), (await txt('#nameError')).length > 0 && (await page.locator('#recordsBody img').count()) === 0);
  await page.fill('#custName', ''); 

  // 13 Edit (update details)
  await page.click('#waitingList button[data-action=edit] >> nth=1'); // S-002 Maria
  check(13, 'Records', 'Edit loads record into form', 'Name=Maria Santos, button "Save Changes"', await page.inputValue('#custName') + ' / ' + await txt('#submitBtn'),
    (await page.inputValue('#custName')) === 'Maria Santos' && (await txt('#submitBtn')) === 'Save Changes');
  await page.fill('#guests', '3'); await page.fill('#custName', 'Maria L. Santos'); await submit();
  const rec2 = await page.evaluate(() => JSON.parse(localStorage.sgQueue).find(q => q.ref === 'S-002'));
  check(14, 'Records', 'Save edited record (name, guests, total recalculated)', 'S-002: Maria L. Santos, 3 guests, PHP 897, still Waiting', JSON.stringify({ n: rec2.name, g: rec2.guests, t: rec2.total, s: rec2.status }),
    rec2.name === 'Maria L. Santos' && rec2.guests === 3 && rec2.total === 897 && rec2.status === 'Waiting');
  await page.click('#waitingList button[data-action=edit] >> nth=1');
  await page.fill('#custPhone', '09171234567'); await submit(); // phone of S-001
  check(15, 'Business rule', 'Edit to a phone already used by another Waiting group', 'Duplicate-phone error', await txt('#phoneError'), (await txt('#phoneError')).includes('already waiting'));
  await page.click('#cancelEdit');
  check(16, 'Records', 'Cancel Editing resets the form', 'Heading "New queue request"', await txt('#formHeading'), (await txt('#formHeading')) === 'New queue request');

  // 17-19 Seating rules
  const optsLea = await page.locator('#waitingList .qcard >> nth=3').locator('select option').allInnerTexts();
  check(17, 'Business rule', 'Group of 10 can only use T7', 'Only T7 offered', optsLea.join(','), optsLea.length === 1 && optsLea[0].startsWith('T7'));
  const optsPedro = await page.locator('#waitingList .qcard >> nth=2').locator('select option').allInnerTexts();
  check(18, 'Business rule', 'Group of 6 only sees T5-T7', 'T5, T6, T7', optsPedro.join(','), optsPedro.length === 3 && optsPedro[0].startsWith('T5'));
  await page.selectOption('#waitingList .qcard >> nth=0 >> select', 'T1');
  await page.click('#waitingList .qcard >> nth=0 >> button[data-action=seat]');
  check(19, 'Records', 'Seat Group S-001 at T1 (status update)', 'S-001 Seated at T1; board shows Taken', (await txt('#tableBoard')).replace(/\n/g, ' ').slice(0, 60),
    (await txt('#seatedNow')).includes('S-001 at table T1') && (await txt('#tableBoard')).includes('Taken: S-001'));
  const optsMaria = await page.locator('#waitingList .qcard >> nth=0').locator('select option').allInnerTexts();
  check(20, 'Business rule', 'Taken table T1 is no longer offered', 'T1 missing from dropdown', optsMaria.join(','), !optsMaria.some(o => o.startsWith('T1')));
  // Conflict via direct call (bypassing UI)
  const conflict = await page.evaluate(() => { changeStatus('S-002', 'Seated', 'T1'); return queue.find(q => q.ref === 'S-002').status; });
  check(21, 'Business rule', 'Force-seat second group at taken T1 (code level)', 'Rejected, S-002 stays Waiting', conflict, conflict === 'Waiting');
  const tooSmall = await page.evaluate(() => { changeStatus('S-004', 'Seated', 'T1'); return queue.find(q => q.ref === 'S-004').status; });
  check(22, 'Business rule', 'Force-seat 10 guests at 4-seat table (code level)', 'Rejected, stays Waiting', tooSmall, tooSmall === 'Waiting');
  const skip = await page.evaluate(() => { changeStatus('S-003', 'Completed'); return queue.find(q => q.ref === 'S-003').status; });
  check(23, 'Business rule', 'Skip Waiting -> Completed (code level)', 'Rejected, stays Waiting', skip, skip === 'Waiting');

  // Call next
  await page.click('#callNext');
  check(24, 'Records', 'Call Next Group seats first waiting group (S-002) on first fitting free table', 'S-002 at T2', (await txt('#seatedNow')).replace(/\n/g, ' '), (await txt('#seatedNow')).includes('S-002 at table T2'));
  await shot('04-queue-status-desktop');

  // Mark done frees table
  await page.click('#seatedNow button[data-action=done] >> nth=0'); // S-001
  check(25, 'Records', 'Mark Done frees the table and sets Completed', 'T1 Free, S-001 Completed', (await txt('#tableBoard')).split('\n').slice(0, 3).join(' '),
    (await page.evaluate(() => queue.find(q => q.ref === 'S-001').status)) === 'Completed' && !(await txt('#tableBoard')).includes('Taken: S-001'));

  // Cancel with confirm (dismiss, then accept)
  nextDialog = 'dismiss';
  await page.click('#waitingList .qcard >> nth=0 >> button[data-action=cancel]');
  check(26, 'Records', 'Cancel Queue, press Cancel on prompt', 'Record stays Waiting', await page.evaluate(() => queue.find(q => q.ref === 'S-003').status), (await page.evaluate(() => queue.find(q => q.ref === 'S-003').status)) === 'Waiting');
  nextDialog = 'accept';
  await page.click('#waitingList .qcard >> nth=0 >> button[data-action=cancel]');
  check(27, 'Records', 'Cancel Queue, press OK', 'S-003 Cancelled', await page.evaluate(() => queue.find(q => q.ref === 'S-003').status), (await page.evaluate(() => queue.find(q => q.ref === 'S-003').status)) === 'Cancelled');
  check(28, 'Records', 'Completed/Cancelled records only appear in All Records with Delete (no Edit)', 'S-001 row has no Edit button',
    String(await page.locator('#recordsBody tr', { hasText: 'S-001' }).locator('[data-action=edit]').count()), (await page.locator('#recordsBody tr', { hasText: 'S-001' }).locator('[data-action=edit]').count()) === 0);

  // Search / filter
  await page.fill('#searchBox', 'pedro');
  check(29, 'Records', 'Search by name "pedro"', '1 row (Pedro Reyes)', String(await page.locator('#recordsBody tr').count()), (await page.locator('#recordsBody tr').count()) === 1);
  await page.fill('#searchBox', '0917');
  check(30, 'Records', 'Search by phone "0917"', 'S-001 row', (await txt('#recordsBody')).slice(0, 30).replace(/\n|\t/g, ' '), (await txt('#recordsBody')).includes('S-001'));
  await page.fill('#searchBox', 'zzz');
  check(31, 'Records', 'Search "zzz" (empty result feedback)', '"No records match your search or filter."', await txt('#emptyMsg'), (await txt('#emptyMsg')).includes('No records match'));
  await page.fill('#searchBox', '');
  await page.selectOption('#statusFilter', 'Cancelled');
  check(32, 'Records', 'Filter status = Cancelled', 'Only cancelled rows', String(await page.locator('#recordsBody tr').count()) + ' row(s)', (await page.locator('#recordsBody tr .badge.Cancelled').count()) === (await page.locator('#recordsBody tr').count()) && (await page.locator('#recordsBody tr').count()) >= 1);
  await page.selectOption('#statusFilter', 'All');
  await shot('05-records-desktop');

  // Delete
  nextDialog = 'dismiss';
  const before = await page.evaluate(() => queue.length);
  await page.click('#recordsBody tr:has-text("S-003") button[data-action=delete]');
  check(33, 'Records', 'Delete, press Cancel on prompt', 'Record stays', 'count ' + before + ' -> ' + await page.evaluate(() => queue.length), (await page.evaluate(() => queue.length)) === before);
  nextDialog = 'accept';
  await page.click('#recordsBody tr:has-text("S-003") button[data-action=delete]');
  check(34, 'Records', 'Delete, press OK', 'Record removed', 'count ' + before + ' -> ' + await page.evaluate(() => queue.length), (await page.evaluate(() => queue.length)) === before - 1);
  await page.click('#recordsBody tr:has-text("S-004") button[data-action=delete]');   // delete the newest number
  await fill('New Guest', '09601234567', 2, 1); await submit();
  check(35, 'Business rule', 'Queue number of a deleted record (newest, S-004) is not reused', 'New record is S-005', await page.evaluate(() => queue[queue.length - 1].ref), (await page.evaluate(() => queue[queue.length - 1].ref)) === 'S-005');

  // Export
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportBtn')]);
  check(36, 'Records', 'Export JSON downloads a file', 'queue-records.json', dl.suggestedFilename(), dl.suggestedFilename() === 'queue-records.json');

  // Persistence
  const snapshot = await page.evaluate(() => JSON.stringify(queue));
  await page.reload();
  check(37, 'Persistence', 'Refresh the page', 'Same records, statuses, tables', 'identical=' + ((await page.evaluate(() => JSON.stringify(queue))) === snapshot), (await page.evaluate(() => JSON.stringify(queue))) === snapshot);
  check(38, 'Persistence', 'Dashboard numbers after refresh', 'Waiting/free tables match records', (await txt('#homeWait')) + ' waiting, ' + (await txt('#homeFree')) + ' free',
    (await txt('#homeWait')) === String(await page.evaluate(() => queue.filter(q => q.status === 'Waiting').length)));

  // Corrupt storage
  const corrupt = [
    ['not JSON text', 'hello{{'],
    ['JSON but not an array', '{"a":1}'],
    ['array with bad items', '[null, 5, {"ref":"S-001"}, {"ref":"S-009","name":"Ok","guests":2,"total":598,"status":"Waiting","phone":"09171234567","pkg":"Pork Only","date":"x"}]'],
    ['two seated at same table', '[{"ref":"S-001","name":"A B","guests":2,"total":1,"status":"Seated","table":"T1"},{"ref":"S-002","name":"C D","guests":2,"total":1,"status":"Seated","table":"T1"}]']
  ];
  const cOut = [];
  for (const [label, val] of corrupt) {
    await page.evaluate(v => localStorage.setItem('sgQueue', v), val);
    await page.reload();
    cOut.push(label + ' => ' + await page.evaluate(() => queue.length) + ' records');
  }
  check(39, 'Persistence', 'Corrupted localStorage (4 variants)', 'Page loads, bad data dropped/repaired, no crash', cOut.join(' ; '),
    cOut[0].endsWith('0 records') && cOut[1].endsWith('0 records') && cOut[2].endsWith('1 records') && (await page.evaluate(() => queue.filter(q => q.status === 'Seated').length)) === 1);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  check(40, 'Records', 'Empty state with no records', '"No queue records yet..."', await txt('#emptyMsg'), (await txt('#emptyMsg')).includes('No queue records yet'));

  // Keyboard focus visible & labels
  const unlabeled = await page.evaluate(() => [...document.querySelectorAll('input,select')].filter(el => !document.querySelector('label[for="' + el.id + '"]')).map(el => el.id));
  check(41, 'Accessibility', 'Every input/select has a label', 'none unlabeled', unlabeled.join(',') || 'none', unlabeled.length === 0);
  await page.focus('#custName');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  check(42, 'Accessibility', 'Keyboard focus outline visible on form field', 'outline-style solid', outline, outline === 'solid');

  // Re-seed a nice dataset for screenshots through the UI
  const people = [['Juan Dela Cruz', '09171234567', 4, 2], ['Maria Santos', '09281234567', 2, 1], ['Pedro Reyes', '09391234567', 6, 3], ['Lea Cruz', '09451234567', 3, 3], ['Ben Lim', '09561234567', 2, 1]];
  for (const p of people) { await fill(...p); await submit(); }
  await page.click('#callNext'); await page.click('#callNext');
  await page.evaluate(() => window.scrollTo(0, 0));

  // Responsive checks
  const sizes = { desktop: [1366, 900], tablet: [820, 1180], mobile: [390, 844] };
  for (const [label, [w, h]] of Object.entries(sizes)) {
    await page.setViewportSize({ width: w, height: h });
    await page.reload();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const smallTargets = await page.evaluate(() => [...document.querySelectorAll('button:not([hidden]), nav a')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.height < 30); }).length);
    check(43 + Object.keys(sizes).indexOf(label), 'Responsive', label + ' ' + w + 'px: no page-level horizontal scroll', 'overflow 0px', overflow + 'px', overflow <= 0);
    await shot('full-' + label, { fullPage: true });
    if (label !== 'desktop') {
      await shot('home-' + label);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.locator('#join').scrollIntoViewIfNeeded();
  await shot('form-mobile');
  await page.locator('#records').scrollIntoViewIfNeeded();
  await shot('queue-mobile');
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.locator('#records').scrollIntoViewIfNeeded();
  await shot('queue-tablet');
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.reload();
  await page.locator('#packages').scrollIntoViewIfNeeded(); await shot('packages-desktop');
  await page.locator('#about').scrollIntoViewIfNeeded(); await shot('about-desktop');

  // Debugging
  check(46, 'Debugging', 'Console errors, failed requests / missing assets during the whole run', '0 errors, 0 failed requests',
    consoleErrors.length + ' console errors, ' + failedRequests.length + ' failed requests' + (consoleErrors.length ? ' [' + consoleErrors[0] + ']' : ''), consoleErrors.length === 0 && failedRequests.length === 0);
  const broken = await page.evaluate(() => [...document.images].filter(i => !i.complete || i.naturalWidth === 0).map(i => i.src));
  const badLinks = await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')].filter(a => !document.querySelector(a.getAttribute('href'))).map(a => a.getAttribute('href')));
  check(47, 'Debugging', 'Broken images and broken in-page links', 'none', 'images: ' + (broken.join(',') || 'none') + '; links: ' + (badLinks.join(',') || 'none'), broken.length === 0 && badLinks.length === 0);

  const ua = await browser.version();
  fs.writeFileSync(path.join(__dirname, 'results-' + browserName + '.json'), JSON.stringify({ browser: browserName, version: ua, results }, null, 2));
  console.log('\n' + browserName + ' ' + ua + ': ' + results.filter(r => r.pass).length + '/' + results.length + ' passed');
  await browser.close();
})();
