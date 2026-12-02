import prisma from '@/lib/prisma';
import { AuthSessionUser } from '@/lib/auth';
import { getISTDiscoveryMonth } from '@/lib/services/sync-engine';
import { AssignmentStatus, UserRole } from '@prisma/client';

const IST_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  dateStyle: 'medium',
  timeStyle: 'short',
});

function fmtIST(date: Date | null | undefined): string | null {
  if (!date) return null;
  return `${IST_FORMATTER.format(date)} IST`;
}

const MONTH_NAMES: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

function extractRequestedYearMonth(userQuery: string, now: Date): string | null {
  const q = userQuery.toLowerCase();
  const explicit = q.match(/\b(202\d)-(0[1-9]|1[0-2])\b/);
  if (explicit) return `${explicit[1]}-${explicit[2]}`;

  for (const [name, monthNum] of Object.entries(MONTH_NAMES)) {
    const re = new RegExp(`\\b${name}(?:\\s+(202\\d))?\\b`, 'i');
    const m = q.match(re);
    if (m) {
      const currentYear = Number(getISTDiscoveryMonth(now).slice(0, 4));
      const currentMonthNum = Number(getISTDiscoveryMonth(now).slice(5, 7));
      const year = m[1]
        ? Number(m[1])
        : monthNum > currentMonthNum
        ? currentYear - 1
        : currentYear;
      return `${year}-${String(monthNum).padStart(2, '0')}`;
    }
  }
  return null;
}

/**
 * Builds a role-scoped, read-only snapshot of ThreatLedger's database & logs
 * for the Groq AI Copilot. Never includes passwords, API keys, or encrypted secrets.
 */
export async function buildCopilotContext(
  caller: AuthSessionUser,
  userQuery: string
): Promise<Record<string, any>> {
  const isAdmin = caller.role === UserRole.ADMIN || caller.role === UserRole.SUPER_ADMIN;
  const profileId = caller.profileId || caller.id;
  const now = new Date();
  const currentMonth = getISTDiscoveryMonth(now);

  // 1. Assignments & Team Workload (Admins see full team; Analysts see only their own)
  const assignmentWhere = isAdmin
    ? {}
    : {
        OR: [{ primaryAnalystId: profileId }, { reviewerId: profileId }],
      };

  const assignments = await prisma.assignment.findMany({
    where: assignmentWhere,
    orderBy: { updatedAt: 'desc' },
    take: 100,
    include: {
      group: { select: { id: true, name: true, victimCount: true, discoveryStatus: true } },
      primaryAnalyst: { select: { id: true, fullName: true, role: true, user: { select: { email: true } } } },
      reviewer: { select: { id: true, fullName: true, role: true } },
      reportSubmissions: {
        orderBy: { versionNumber: 'desc' },
        take: 1,
        select: { versionNumber: true, emailStatus: true, reviewStatus: true, submittedAt: true },
      },
    },
  });

  const analystStatsMap = new Map<string, any>();
  const overdueAssignments: any[] = [];
  const activeAssignments: any[] = [];
  const completedAssignments: any[] = [];

  for (const a of assignments) {
    const analystName = a.primaryAnalyst?.fullName || 'Unknown';
    const analystKey = a.primaryAnalystId;
    if (!analystStatsMap.has(analystKey)) {
      analystStatsMap.set(analystKey, {
        analystName,
        email: a.primaryAnalyst?.user?.email,
        role: a.primaryAnalyst?.role,
        total: 0,
        assigned: 0,
        inProgress: 0,
        submittedForReview: 0,
        changesRequested: 0,
        approvedOnTime: 0,
        approvedLate: 0,
        currentlyOverdue: 0,
        tasks: [],
      });
    }
    const stat = analystStatsMap.get(analystKey);
    stat.total++;

    const isTerminal =
      a.status === AssignmentStatus.APPROVED_COMPLETED ||
      a.status === AssignmentStatus.CANCELLED ||
      a.status === AssignmentStatus.REJECTED;

    const isCurrentlyOverdue = Boolean(!isTerminal && a.dueDate && a.dueDate < now);
    const daysOverdue =
      isCurrentlyOverdue && a.dueDate
        ? Math.max(1, Math.ceil((now.getTime() - a.dueDate.getTime()) / (1000 * 60 * 60 * 24)))
        : 0;

    if (a.status === AssignmentStatus.ASSIGNED || a.status === AssignmentStatus.ACCEPTED) stat.assigned++;
    if (a.status === AssignmentStatus.IN_PROGRESS) stat.inProgress++;
    if (a.status === AssignmentStatus.SUBMITTED_FOR_REVIEW) stat.submittedForReview++;
    if (a.status === AssignmentStatus.CHANGES_REQUESTED) stat.changesRequested++;
    if (isCurrentlyOverdue) stat.currentlyOverdue++;

    if (a.status === AssignmentStatus.APPROVED_COMPLETED) {
      const completedAt = a.submittedAt || a.approvedAt || a.updatedAt;
      if (a.dueDate && completedAt > a.dueDate) {
        stat.approvedLate++;
      } else {
        stat.approvedOnTime++;
      }
      completedAssignments.push({
        group: a.group.name,
        title: a.title,
        analyst: analystName,
        reviewer: a.reviewer?.fullName,
        dueDate: fmtIST(a.dueDate),
        submittedAt: fmtIST(a.submittedAt),
        approvedAt: fmtIST(a.approvedAt),
        timely: !a.dueDate || completedAt <= a.dueDate,
      });
    } else if (!isTerminal) {
      const item = {
        group: a.group.name,
        title: a.title,
        status: a.status,
        priority: a.priority,
        analyst: analystName,
        reviewer: a.reviewer?.fullName,
        dueDate: fmtIST(a.dueDate),
        isOverdue: isCurrentlyOverdue,
        daysOverdue,
        latestSubmission: a.reportSubmissions[0] || null,
      };
      activeAssignments.push(item);
      if (isCurrentlyOverdue) overdueAssignments.push(item);
    }

    stat.tasks.push({
      group: a.group.name,
      status: a.status,
      priority: a.priority,
      dueDate: fmtIST(a.dueDate),
      isOverdue: isCurrentlyOverdue,
    });
  }

  // 2. Admin-only Logs (AuditLog, AssignmentEvent, ApiSyncRun, Team Members)
  let adminLogsContext: Record<string, any> | undefined;
  if (isAdmin) {
    const [auditLogs, recentEvents, syncRuns, teamMembers] = await Promise.all([
      prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: {
          actorName: true,
          actorEmail: true,
          action: true,
          targetType: true,
          targetId: true,
          createdAt: true,
        },
      }),
      prisma.assignmentEvent.findMany({
        orderBy: { createdAt: 'desc' },
        take: 30,
        include: { assignment: { select: { title: true, group: { select: { name: true } } } } },
      }),
      prisma.apiSyncRun.findMany({
        orderBy: { startedAt: 'desc' },
        take: 10,
        select: {
          syncSource: true,
          status: true,
          recordsFetched: true,
          newGroupsFound: true,
          errorMessage: true,
          startedAt: true,
        },
      }),
      prisma.userProfile.findMany({
        include: { user: { select: { email: true, status: true } } },
      }),
    ]);

    adminLogsContext = {
      teamDirectory: teamMembers.map((m) => ({
        fullName: m.fullName,
        email: m.user.email,
        role: m.role,
        status: m.user.status,
        lastLoginAt: fmtIST(m.lastLoginAt),
      })),
      recentAuditLogs: auditLogs.map((l) => ({
        actor: l.actorName || l.actorEmail || 'System',
        action: l.action,
        targetType: l.targetType,
        at: fmtIST(l.createdAt),
      })),
      recentAssignmentEvents: recentEvents.map((e) => ({
        group: e.assignment?.group?.name,
        eventType: e.eventType,
        oldStatus: e.oldStatus,
        newStatus: e.newStatus,
        reason: e.reason,
        at: fmtIST(e.createdAt),
      })),
      recentSyncRuns: syncRuns.map((s) => ({
        source: s.syncSource,
        status: s.status,
        recordsFetched: s.recordsFetched,
        newGroupsFound: s.newGroupsFound,
        error: s.errorMessage,
        at: fmtIST(s.startedAt),
      })),
    };
  }

  const requestedYearMonth = extractRequestedYearMonth(userQuery, now);

  // 3. Threat Actor, CVE, Malware/Tools, MITRE ATT&CK & Victim Intelligence
  const [
    totalGroups,
    newlyListedThisMonth,
    recentMonthlyDiscoveries,
    requestedMonthGroups,
    totalVictims,
    topSectors,
    topCountries,
    groupsWithIntel,
    recentVictims,
  ] = await Promise.all([
    prisma.ransomwareGroup.count(),
    prisma.ransomwareGroup.findMany({
      where: { discoveryMonth: currentMonth },
      select: {
        name: true,
        victimCount: true,
        source: true,
        firstClaimAt: true,
        status: true,
      },
      orderBy: { victimCount: 'desc' },
      take: 25,
    }),
    prisma.ransomwareGroup.findMany({
      where: {
        discoveryMonth: { not: null },
      },
      select: {
        name: true,
        discoveryMonth: true,
        discoveryStatus: true,
        victimCount: true,
        source: true,
        firstClaimAt: true,
        status: true,
      },
      orderBy: [{ discoveryMonth: 'desc' }, { victimCount: 'desc' }],
      take: 80,
    }),
    requestedYearMonth
      ? (() => {
          const [yr, mo] = requestedYearMonth.split('-').map(Number);
          const startUtc = new Date(Date.UTC(yr, mo - 1, 1) - 5.5 * 3600 * 1000);
          const endUtc = new Date(Date.UTC(yr, mo, 1) - 5.5 * 3600 * 1000);
          return prisma.ransomwareGroup.findMany({
            where: {
              OR: [
                { discoveryMonth: requestedYearMonth },
                { firstClaimAt: { gte: startUtc, lt: endUtc } },
              ],
            },
            select: {
              name: true,
              discoveryMonth: true,
              discoveryStatus: true,
              victimCount: true,
              source: true,
              firstClaimAt: true,
              status: true,
            },
            orderBy: { victimCount: 'desc' },
            take: 50,
          });
        })()
      : Promise.resolve([]),
    prisma.victim.count(),
      prisma.victim.groupBy({
        by: ['sector'],
        where: { sector: { not: null } },
        _count: { sector: true },
        orderBy: { _count: { sector: 'desc' } },
        take: 6,
      }),
      prisma.victim.groupBy({
        by: ['country'],
        where: { country: { not: null } },
        _count: { country: true },
        orderBy: { _count: { country: 'desc' } },
        take: 6,
      }),
      prisma.ransomwareGroup.findMany({
        where: {
          OR: [
            { ttps: { some: {} } },
            { cves: { some: {} } },
            { tools: { some: {} } },
          ],
        },
        take: 8,
        orderBy: { victimCount: 'desc' },
        include: {
          ttps: { take: 6, select: { mitreTactic: true, mitreTechniqueId: true, mitreTechniqueName: true } },
          cves: { take: 6, select: { cveId: true, cvssScore: true } },
          tools: { take: 6, select: { toolName: true, category: true } },
        },
      }),
      prisma.victim.findMany({
        orderBy: { discoveredAt: 'desc' },
        take: 8,
        include: { group: { select: { name: true } } },
      }),
    ]);

  // Keyword-matched threat actors or CVEs from the user's question
  const tokens = userQuery
    .toLowerCase()
    .split(/[^a-z0-9._-]+/)
    .filter((t) => t.length >= 3 && !['the', 'and', 'for', 'with', 'what', 'who', 'all', 'are', 'how', 'tell', 'show', 'their', 'this', 'that', 'from', 'cve', 'malware', 'technique', 'deadline', 'status'].includes(t));

  let matchedGroups: any[] = [];
  if (tokens.length > 0) {
    matchedGroups = await prisma.ransomwareGroup.findMany({
      where: {
        OR: tokens.slice(0, 5).flatMap((tok) => [
          { name: { contains: tok, mode: 'insensitive' as const } },
          { description: { contains: tok, mode: 'insensitive' as const } },
          { cves: { some: { cveId: { contains: tok, mode: 'insensitive' as const } } } },
          { tools: { some: { toolName: { contains: tok, mode: 'insensitive' as const } } } },
        ]),
      },
      take: 5,
      include: {
        ttps: { take: 8, select: { mitreTactic: true, mitreTechniqueId: true, mitreTechniqueName: true } },
        cves: { take: 8, select: { cveId: true, cvssScore: true } },
        tools: { take: 8, select: { toolName: true, category: true } },
        victims: {
          take: 6,
          orderBy: { discoveredAt: 'desc' },
          select: { victimName: true, country: true, sector: true, discoveredAt: true },
        },
      },
    });
  }

  return {
    currentTimeIST: fmtIST(now),
    reportingMonth: currentMonth,
    caller: { fullName: caller.fullName, role: caller.role },
    operations: {
      analystWorkloadSummary: Array.from(analystStatsMap.values()),
      overdueAssignments: overdueAssignments.slice(0, 15),
      activeAssignments: activeAssignments.slice(0, 15),
      recentlyCompletedAssignments: completedAssignments.slice(0, 10),
    },
    ...(adminLogsContext
      ? {
          adminLogs: {
            ...adminLogsContext,
            recentAuditLogs: adminLogsContext.recentAuditLogs.slice(0, 12),
            recentAssignmentEvents: adminLogsContext.recentAssignmentEvents.slice(0, 10),
            recentSyncRuns: adminLogsContext.recentSyncRuns.slice(0, 5),
          },
        }
      : {}),
    threatIntelligence: {
      totalGroupsTracked: totalGroups,
      totalIndexedVictims: totalVictims,
      newlyEmergedThisMonth: newlyListedThisMonth.slice(0, 15).map((g) => ({
        name: g.name,
        victimCount: g.victimCount,
        firstClaimAt: fmtIST(g.firstClaimAt),
        status: g.status,
      })),
      newlyEmergedByRecentMonths: recentMonthlyDiscoveries.slice(0, 40).reduce((acc, g) => {
        const key = g.discoveryMonth || 'unknown';
        if (!acc[key]) acc[key] = [];
        if (acc[key].length < 8) {
          acc[key].push({
            name: g.name,
            victimCount: g.victimCount,
            firstClaimAt: fmtIST(g.firstClaimAt),
            status: g.status,
          });
        }
        return acc;
      }, {} as Record<string, any[]>),
      ...(requestedYearMonth
        ? {
            requestedMonthFilter: requestedYearMonth,
            requestedMonthDiscoveredGroups: requestedMonthGroups.slice(0, 20).map((g) => ({
              name: g.name,
              discoveryMonth: g.discoveryMonth,
              victimCount: g.victimCount,
              firstClaimAt: fmtIST(g.firstClaimAt),
              status: g.status,
            })),
          }
        : {}),
      topTargetedSectors: topSectors.map((s) => ({ sector: s.sector, count: s._count.sector })),
      topTargetedCountries: topCountries.map((c) => ({ country: c.country, count: c._count.country })),
      enrichedGroupsWithTTPsCVEsTools: groupsWithIntel.map((g) => ({
        name: g.name,
        victimCount: g.victimCount,
        description: g.description ? g.description.slice(0, 140) : null,
        ttps: g.ttps,
        cves: g.cves,
        toolsAndMalware: g.tools,
      })),
      matchedGroupsForQuery: matchedGroups.map((g) => ({
        name: g.name,
        status: g.status,
        discoveryStatus: g.discoveryStatus,
        victimCount: g.victimCount,
        description: g.description ? g.description.slice(0, 220) : null,
        firstClaimAt: fmtIST(g.firstClaimAt),
        lastSeenAt: fmtIST(g.lastSeenAt),
        ttps: g.ttps,
        cves: g.cves,
        toolsAndMalware: g.tools,
        sampleVictims: g.victims,
      })),
      latestVictims: recentVictims.map((v) => ({
        victim: v.victimName,
        group: v.group?.name,
        sector: v.sector,
        country: v.country,
        discoveredAt: fmtIST(v.discoveredAt),
      })),
    },
  };
}

/**
 * Builds targeted context for a single assignment's AI Research Brief.
 */
export async function buildTaskResearchBriefContext(assignmentId: string, caller: AuthSessionUser) {
  const profileId = caller.profileId || caller.id;
  const assignment = await prisma.assignment.findUnique({
    where: { id: assignmentId },
    include: {
      group: {
        include: {
          aliases: true,
          ttps: true,
          cves: true,
          tools: true,
          victims: {
            take: 40,
            orderBy: { discoveredAt: 'desc' },
          },
        },
      },
      primaryAnalyst: { select: { fullName: true } },
      reviewer: { select: { fullName: true } },
    },
  });

  if (!assignment) {
    throw new Error('Assignment not found');
  }

  if (
    caller.role === UserRole.ANALYST &&
    assignment.primaryAnalystId !== profileId &&
    assignment.reviewerId !== profileId
  ) {
    throw new Error('FORBIDDEN');
  }

  return {
    assignmentTitle: assignment.title,
    priority: assignment.priority,
    dueDate: fmtIST(assignment.dueDate),
    instructions: assignment.instructions,
    group: {
      name: assignment.group.name,
      aliases: assignment.group.aliases.map((a) => a.alias),
      description: assignment.group.description,
      websiteUrl: assignment.group.websiteUrl,
      victimCount: assignment.group.victimCount,
      firstClaimAt: fmtIST(assignment.group.firstClaimAt),
      lastSeenAt: fmtIST(assignment.group.lastSeenAt),
      ttps: assignment.group.ttps,
      cves: assignment.group.cves,
      toolsAndMalware: assignment.group.tools,
      recentVictims: assignment.group.victims.map((v) => ({
        victimName: v.victimName,
        country: v.country,
        sector: v.sector,
        domain: v.domain,
        discoveredAt: fmtIST(v.discoveredAt),
      })),
    },
  };
}
