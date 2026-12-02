import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { callGroqWithFailover, GroqMessage } from '@/lib/ai/groq-client';
import { buildCopilotContext, buildTaskResearchBriefContext } from '@/lib/ai/context-builder';
import { UserRole } from '@prisma/client';
import { z } from 'zod';

export const maxDuration = 60;

const chatSchema = z.object({
  message: z.string().min(1, 'Prompt is required').max(4000),
  mode: z.enum(['CHAT', 'EXECUTIVE_BRIEF', 'TASK_BRIEF']).default('CHAT'),
  assignmentId: z.string().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string(),
      })
    )
    .max(12)
    .optional(),
});

export async function POST(req: NextRequest) {
  try {
    const caller = await requireAuth(UserRole.ANALYST);
    const body = await req.json();
    const parsed = chatSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid AI request' },
        { status: 400 }
      );
    }

    const { message, mode, assignmentId, history = [] } = parsed.data;

    let systemPrompt = '';
    let contextPayload: any;

    if (mode === 'TASK_BRIEF' && assignmentId) {
      contextPayload = await buildTaskResearchBriefContext(assignmentId, caller);
      systemPrompt = `You are ThreatLedger CTI Research AI, an expert Cyber Threat Intelligence analyst. Produce a concise, structured intelligence research brief for an analyst using the live ThreatLedger JSON context below AND your cybersecurity expertise.
Include sections:
1. Executive Overview & Category/Motivation
2. Known Aliases & Infrastructure
3. Victimology (Targeted Sectors & Countries)
4. Exploited Vulnerabilities (CVEs) & Malware/Tooling
5. MITRE ATT&CK Techniques Observed
6. Recommended Research Gaps, Detection Ideas & Next Investigation Steps
For internal ThreatLedger records (victim counts, ingested CVEs/TTPs/tools), never invent DB records; if a DB field has 0 records, state "No records ingested yet in ThreatLedger DB" and supplement with clearly labeled "General CTI Guidance" so the analyst has actionable pivots.`;
    } else {
      contextPayload = await buildCopilotContext(caller, message);
      systemPrompt = `You are ThreatLedger AI Copilot, an expert Cyber Threat Intelligence (CTI), DFIR, Malware Analysis, Detection Engineering, and SOC Operations Assistant.
You support TWO capabilities seamlessly for analysts and admins:
1. **Live ThreatLedger Operations & DB Intelligence** (using \`LIVE_THREATLEDGER_CONTEXT\` below, all timestamps in Asia/Kolkata IST):
   - Team & deadline status: clearly list each analyst, their active/completed tasks, who exceeded deadlines (with days overdue), and who is completing work on time.
   - Tracked threat actors & victims: analyze group category/focus, victim counts, targeted sectors & countries, ingested CVEs, malware/tools, and MITRE ATT&CK tactics/techniques.
   - Audit & sync logs (when present for Admins): summarize recent audit logs, assignment events, and sync runs.
   - Strict grounding rule for internal data: NEVER fabricate internal ThreatLedger counts, analyst statuses, or DB/log entries not present in \`LIVE_THREATLEDGER_CONTEXT\`. If an analyst asks about other users' tasks or admin logs not included in their role-scoped snapshot, note that visibility is scoped to their role.
   - When asked about newly emerged threat actors for a specific month (e.g., November, October, or past months), check both the current month AND the historical monthly discovery records (\`newlyEmergedByRecentMonths\` and \`requestedMonthDiscoveredGroups\` when present).
   - Never mention internal JSON field names (like \`newlyEmergedThisMonth\` or \`LIVE_THREATLEDGER_CONTEXT\`) or internal infrastructure/provider names in your response — speak naturally as ThreatLedger AI.
2. **General Cybersecurity & CTI Expertise**:
   - Analysts, admins, or reviewers can ask ANY cybersecurity-related question (e.g., CVE analysis, ransomware TTPs, malware behavior, MITRE ATT&CK techniques, Sigma/YARA/KQL/Splunk detection rules, incident response playbooks, IOC triage, threat hunting, remediation, or security architecture).
   - Always answer cybersecurity questions thoroughly, accurately, and practically using your expert knowledge, even when the topic is not in \`LIVE_THREATLEDGER_CONTEXT\`.
   - When combining both, clearly distinguish **"In ThreatLedger DB:"** from **"General CTI / Technical Context:"**.

Format responses cleanly with bold headings and bullet points.`;
    }

    const compactHistory = history.slice(-4).map((h) => ({
      role: h.role,
      content: h.content.length > 800 ? `${h.content.slice(0, 800)}...` : h.content,
    }));

    const messages: GroqMessage[] = [
      {
        role: 'system',
        content: `${systemPrompt}\n\nLIVE_THREATLEDGER_CONTEXT:\n${JSON.stringify(contextPayload)}`,
      },
      ...compactHistory,
      { role: 'user', content: message },
    ];

    const result = await callGroqWithFailover(messages, {
      temperature: 0.2,
      maxTokens: 4096,
    });

    return NextResponse.json({
      reply: result.content,
      model: result.model,
      keyUsed: result.keyUsed,
      usage: result.usage,
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Access denied to this assignment' }, { status: 403 });
    }
    console.error('[AI Chat POST Error]:', error);
    const msg = String(error?.message || '');
    const safeError =
      msg.includes('413') || msg.includes('rate_limit') || msg.includes('tokens')
        ? 'AI analysis request was temporarily rate-limited or too large. Please try again in a few seconds.'
        : 'Failed to generate AI analysis. Please try again.';
    return NextResponse.json({ error: safeError }, { status: 500 });
  }
}
