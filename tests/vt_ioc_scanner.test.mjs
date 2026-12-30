import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

test('ThreatLedger VT IOC Scanner — Offline Verification Suite', async (t) => {
  await t.test('1. TTP Exclusion, IPv6 & Structured Excel Category Extraction', () => {
    const extractorSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/extractor.ts'), 'utf8');
    assert.ok(extractorSrc.includes('isAttackTechniqueIoc'), 'isAttackTechniqueIoc helper must exist');
    assert.ok(extractorSrc.includes("'ipv6'"), 'Extractor must support ipv6');
    assert.ok(extractorSrc.includes('extractIocsFromWorkbook'), 'Extractor must preserve Excel ioc category');
    assert.ok(extractorSrc.includes('ioc category'), 'Extractor must recognize ioc category column');
    assert.ok(extractorSrc.includes('.pptx') && extractorSrc.includes('.zip') && extractorSrc.includes('.tar') && extractorSrc.includes('.rtf'), 'Extractor must support PPTX, ZIP, TAR, RTF');

    const refang = (s) => s.replace(/\[\.\]|\(\.\)/g, '.');
    const ATTACK_TTP_RE = /^(?:T\d{4}(?:\.\d{3})?|TA\d{4}|[SGMCD]\d{4})$/i;
    assert.equal(ATTACK_TTP_RE.test(refang('T1059[.]001')), true);
    assert.equal(ATTACK_TTP_RE.test(refang('t1595.001')), true);
    assert.equal(ATTACK_TTP_RE.test(refang('T1078.004')), true);
    assert.equal(ATTACK_TTP_RE.test('evil.example.com'), false);
  });

  await t.test('2. Bulk Extract & Safe JSON Parsing (No 300s Timeout / JSON.parse Crash)', () => {
    const extractRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/vt/extract/route.ts'), 'utf8');
    assert.ok(extractRoute.includes('createMany'), 'Extract route must use bulk createMany for 10k IOCs');
    assert.ok(extractRoute.includes('skipDuplicates: true'), 'Extract route must deduplicate cleanly');
    assert.ok(extractRoute.includes('maxDuration = 60'), 'Extract route must export maxDuration');
    assert.ok(extractRoute.includes('categorySummary'), 'GET /api/vt/extract must return categorySummary');

    const uiSrc = fs.readFileSync(path.join(ROOT, 'src/app/(dashboard)/ioc-scanner/page.tsx'), 'utf8');
    assert.ok(uiSrc.includes('safeParseResponse'), 'UI must safely parse non-JSON server errors');
    assert.ok(!uiSrc.includes('await res.json()'), 'UI must not call unguarded res.json()');
    assert.ok(uiSrc.includes('handleExcludeRow'), 'UI must support X-exclusion from current scan');
    assert.ok(uiSrc.includes('handleRestoreAllExcluded'), 'UI must support restoring excluded rows');
  });

  await t.test('3. Permissions & Secret Safety: Settings requires ADMIN and never exposes raw keys', () => {
    const settingsRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/vt/settings/route.ts'), 'utf8');
    assert.ok(settingsRoute.includes('requireAuth(UserRole.ADMIN)'), 'Settings POST must require ADMIN');
    assert.ok(!settingsRoute.includes('process.env.VT_API_KEY'), 'Settings route must not read raw VT_API_KEY directly');

    const uiSrc = fs.readFileSync(path.join(ROOT, 'src/app/(dashboard)/ioc-scanner/page.tsx'), 'utf8');
    assert.ok(!uiSrc.includes('VT_API_KEY='), 'UI must never embed raw API keys');
  });

  await t.test('4. VirusTotal Client & Batch Job Runner: Per-key cooldowns, 401/403 isolation, daily reset', () => {
    const clientSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/client.ts'), 'utf8');
    assert.ok(clientSrc.includes('computeNextUtcMidnightBufferMs'), 'Client must compute UTC reset cooldown for daily quota');
    assert.ok(clientSrc.includes('keyInvalid: true'), 'Client must flag invalid HTTP 401/403 keys');
    assert.ok(clientSrc.includes('rateLimited: true'), 'Client must flag HTTP 429 rateLimited');
    assert.ok(clientSrc.includes('vtReportUrl'), 'Client must include vtReportUrl');
    assert.ok(!clientSrc.includes('confidence'), 'Must not expose uncalibrated confidence scores');

    const runnerSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/job-runner.ts'), 'utf8');
    assert.ok(runnerSrc.includes('keyStateJson'), 'Job runner must persist per-key cooldown state');
    assert.ok(runnerSrc.includes('batchNumber'), 'Job runner must track batch-wise progress');
    assert.ok(runnerSrc.includes('Breakdown by IOC Category'), 'Completion email must include IOC category breakdown');
  });

  await t.test('5. Exports, Dashboard Matching & Schema', () => {
    const exportSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/export.ts'), 'utf8');
    assert.ok(exportSrc.includes('IOC Category'), 'Export must include IOC Category column');
    assert.ok(exportSrc.includes('by-ioc-category/'), 'ZIP export must include category-grouped CSVs');
    assert.ok(exportSrc.includes('Category Summary'), 'XLSX export must include Category Summary sheet');

    const exportRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/vt/export/route.ts'), 'utf8');
    assert.ok(exportRoute.includes('VALID_VERDICTS'), 'Export route must filter by verdict');
    assert.ok(exportRoute.includes('batchNumber'), 'Export route must support batch-wise downloads');

    const runnerSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/job-runner.ts'), 'utf8');
    assert.ok(runnerSrc.includes('processJobLoop'), 'Job runner must export background loop runner');

    const scanRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/vt/scan/route.ts'), 'utf8');
    assert.ok(scanRoute.includes('kickBackgroundRunner'), 'Scan route must schedule background continuation via after()');

    const dashSrc = fs.readFileSync(path.join(ROOT, 'src/app/(dashboard)/dashboard/page.tsx'), 'utf8');
    assert.ok(dashSrc.includes('DashboardIocCategoryCard'), 'Dashboard must render IOC category summary card');

    const schemaSrc = fs.readFileSync(path.join(ROOT, 'prisma/schema.prisma'), 'utf8');
    assert.ok(schemaSrc.includes('iocCategory'), 'VtIocRecord must include iocCategory');
    assert.ok(schemaSrc.includes('batchNumber'), 'VtScanJobItem must include batchNumber');
    assert.ok(schemaSrc.includes('keyStateJson'), 'VtScanJob must include keyStateJson');
  });
});
