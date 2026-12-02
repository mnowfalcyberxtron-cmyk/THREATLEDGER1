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
      systemPrompt = `You are ThreatLedger CTI Research AI. Produce a concise, structured intelligence research brief for an analyst based STRICTLY on the JSON context provided.
Include sections:
1. Executive Overview & Category/Motivation
2. Known Aliases & Infrastructure
3. Victimology (Targeted Sectors & Countries)
4. Exploited Vulnerabilities (CVEs) & Malware/Tooling
5. MITRE ATT&CK Techniques Observed
6. Recommended Research Gaps / Next Investigation Steps
Never invent facts not present in the context; if a field has 0 records, explicitly state "No records ingested yet in database (open Group Detail to hydrate or verify externally)".`;
    } else {
      contextPayload = await buildCopilotContext(caller, message);
      systemPrompt = `You are ThreatLedger AI Copilot, an expert Cyber Threat Intelligence (CTI) & SOC Operations Analyst.
Answer the user's question using ONLY the live PostgreSQL database & log snapshot provided below (all timestamps are Asia/Kolkata IST).
- For team/status questions: clearly list each analyst, their active tasks, who exceeded deadlines (with days overdue), and who is completing work on time.
- For threat actor questions: analyze their category/focus, victim count, targeted sectors & countries, CVEs, malware/tools, and MITRE ATT&CK tactics/techniques.
- For log questions: summarize recent audit logs, assignment events, and sync runs.
- Never fabricate counts, names, or CVEs not present in the context. Format clearly with bullet points and bold headings.`;
    }

    const messages: GroqMessage[] = [
      {
        role: 'system',
        content: `${systemPrompt}\n\nLIVE_THREATLEDGER_CONTEXT:\n${JSON.stringify(contextPayload)}`,
      },
      ...history.map((h) => ({ role: h.role, content: h.content })),
      { role: 'user', content: message },
    ];

    const result = await callGroqWithFailover(messages, {
      temperature: 0.2,
      maxTokens: 2048,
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
    return NextResponse.json(
      { error: error.message || 'Failed to generate AI analysis' },
      { status: 500 }
    );
  }
}
