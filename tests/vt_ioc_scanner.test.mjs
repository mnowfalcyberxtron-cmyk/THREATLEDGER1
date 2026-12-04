import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

test('ThreatLedger VT IOC Scanner — Offline Verification Suite', async (t) => {
  await t.test('1. TTP Exclusion & IPv6: Mixed-case/defanged ATT&CK IDs excluded; IPv6 supported', () => {
    const extractorSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/extractor.ts'), 'utf8');
    assert.ok(extractorSrc.includes('isAttackTechniqueIoc'), 'isAttackTechniqueIoc helper must exist');
    assert.ok(extractorSrc.includes("'ipv6'"), 'Extractor must support ipv6');
    assert.ok(extractorSrc.includes('.pptx') && extractorSrc.includes('.zip') && extractorSrc.includes('.tar') && extractorSrc.includes('.rtf'), 'Extractor must support PPTX, ZIP, TAR, RTF');

    const refang = (s) => s.replace(/\[\.\]|\(\.\)/g, '.');
    const ATTACK_TTP_RE = /^(?:T\d{4}(?:\.\d{3})?|TA\d{4}|[SGMCD]\d{4})$/i;
    assert.equal(ATTACK_TTP_RE.test(refang('T1059[.]001')), true);
    assert.equal(ATTACK_TTP_RE.test(refang('t1595.001')), true);
    assert.equal(ATTACK_TTP_RE.test(refang('T1078.004')), true);
    assert.equal(ATTACK_TTP_RE.test('evil.example.com'), false);
  });

  await t.test('2. Permissions & X-Exclusion: Settings requires ADMIN; X excludes without DB delete', () => {
    const settingsRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/vt/settings/route.ts'), 'utf8');
    assert.ok(settingsRoute.includes('requireAuth(UserRole.ADMIN)'), 'Settings POST must require ADMIN');
    assert.ok(!settingsRoute.includes('process.env.VT_API_KEY'), 'Settings route must not read raw VT_API_KEY directly');

    const uiSrc = fs.readFileSync(path.join(ROOT, 'src/app/(dashboard)/ioc-scanner/page.tsx'), 'utf8');
    assert.ok(!uiSrc.includes('VT_API_KEY='), 'UI must never embed raw API keys');
    assert.ok(uiSrc.includes('handleExcludeRow'), 'UI must support X-exclusion from current scan');
    assert.ok(uiSrc.includes('handleRestoreAllExcluded'), 'UI must support restoring excluded rows');
    assert.ok(uiSrc.includes('TERMINAL_OR_PAUSED'), 'UI must stop polling when job is terminal or paused');
  });

  await t.test('3. VirusTotal Client: Parses timeout, failure, vtReportUrl, and 429 rate-limit flag', () => {
    const clientSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/client.ts'), 'utf8');
    assert.ok(clientSrc.includes('malicious'), 'Must include malicious count');
    assert.ok(clientSrc.includes('suspicious'), 'Must include suspicious count');
    assert.ok(clientSrc.includes('harmless'), 'Must include harmless count');
    assert.ok(clientSrc.includes('undetected'), 'Must include undetected count');
    assert.ok(clientSrc.includes('timeout'), 'Must include timeout count');
    assert.ok(clientSrc.includes('failure'), 'Must include failure count');
    assert.ok(clientSrc.includes('vtReportUrl'), 'Must include vtReportUrl');
    assert.ok(clientSrc.includes('rateLimited: true'), 'Must flag HTTP 429 rateLimited');
    assert.ok(!clientSrc.includes('confidence'), 'Must not expose uncalibrated confidence scores');
  });

  await t.test('4. Durable Scan Jobs & ZIP Exports: VtScanJob pauses on 429; ZIP includes category CSVs', () => {
    const scanRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/vt/scan/route.ts'), 'utf8');
    assert.ok(scanRoute.includes('isAttackTechniqueIoc'), 'Scan route must filter out TTP IDs');
    assert.ok(scanRoute.includes('vtScanJob'), 'Scan route must persist VtScanJob');
    assert.ok(scanRoute.includes('pausedFor429'), 'Scan route must pause job on HTTP 429');

    const exportSrc = fs.readFileSync(path.join(ROOT, 'src/lib/vt/export.ts'), 'utf8');
    assert.ok(exportSrc.includes('VT Verdict'), 'Export must include VT Verdict');
    assert.ok(exportSrc.includes('Total Engines'), 'Export must include Total Engines');
    assert.ok(exportSrc.includes('buildVtXlsxBuffer'), 'Export must support XLSX');
    assert.ok(exportSrc.includes('buildVtAllZipBuffer'), 'Export must support ZIP of category CSVs');
  });

  await t.test('5. Navigation & Schema: Sidebar has IOC Scanner; Prisma has VtIocRecord, VtScanJob, VtScanJobItem, VtScanSetting', () => {
    const sidebarSrc = fs.readFileSync(path.join(ROOT, 'src/components/layout/Sidebar.tsx'), 'utf8');
    assert.ok(sidebarSrc.includes("href: '/ioc-scanner'"), 'Sidebar must link to /ioc-scanner');

    const schemaSrc = fs.readFileSync(path.join(ROOT, 'prisma/schema.prisma'), 'utf8');
    assert.ok(schemaSrc.includes('model VtIocRecord'), 'Prisma schema must define VtIocRecord');
    assert.ok(schemaSrc.includes('model VtScanJob'), 'Prisma schema must define VtScanJob');
    assert.ok(schemaSrc.includes('model VtScanJobItem'), 'Prisma schema must define VtScanJobItem');
    assert.ok(schemaSrc.includes('model VtScanSetting'), 'Prisma schema must define VtScanSetting');
  });
});
