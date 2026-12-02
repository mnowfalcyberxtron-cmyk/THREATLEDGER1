import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { recordAuditLog } from '@/lib/audit';
import { sendEmail } from '@/lib/email/mailer';
import { UserRole, InvitationStatus } from '@prisma/client';
import crypto from 'crypto';
import { z } from 'zod';

const inviteSchema = z.object({
  email: z.string().email('Valid email is required').toLowerCase().trim(),
  role: z.enum(['ADMIN', 'ANALYST']),
});

export async function GET() {
  try {
    await requireAuth(UserRole.ADMIN);

    const invitations = await prisma.invitation.findMany({
      where: {
        status: InvitationStatus.PENDING,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        role: true,
        token: true,
        status: true,
        expiresAt: true,
        createdAt: true,
      },
    });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
    return NextResponse.json({
      invitations: invitations.map((inv) => ({
        ...inv,
        inviteLink: `${appUrl}/invite/${inv.token}`,
      })),
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED' || error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Administrative privileges required' }, { status: 403 });
    }
    console.error('[Invite GET] Error:', error);
    return NextResponse.json({ error: 'Failed to load pending invitations' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const caller = await requireAuth(UserRole.ADMIN);
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Invitation ID is required' }, { status: 400 });
    }

    const existing = await prisma.invitation.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Invitation not found' }, { status: 404 });
    }

    await prisma.invitation.update({
      where: { id },
      data: { status: InvitationStatus.REVOKED },
    });

    await recordAuditLog({
      actorId: caller.id,
      actorName: caller.fullName,
      actorEmail: caller.email,
      action: 'TEAM_INVITATION_REVOKED',
      targetType: 'INVITATION',
      targetId: id,
      afterJson: { email: existing.email, role: existing.role },
    });

    return NextResponse.json({ success: true, message: `Invitation for ${existing.email} revoked.` });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED' || error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Administrative privileges required' }, { status: 403 });
    }
    console.error('[Invite DELETE] Error:', error);
    return NextResponse.json({ error: 'Failed to revoke invitation' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const caller = await requireAuth(UserRole.ADMIN);
    const body = await req.json();
    const parsed = inviteSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid invitation data' },
        { status: 400 }
      );
    }

    const { email, role } = parsed.data;

    // Check if user already exists
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return NextResponse.json(
        { error: 'A team member with this email address already exists.' },
        { status: 409 }
      );
    }

    // Check if there is an active pending invitation
    const existingInvite = await prisma.invitation.findFirst({
      where: {
        email,
        status: InvitationStatus.PENDING,
        expiresAt: { gt: new Date() },
      },
    });

    if (existingInvite) {
      return NextResponse.json(
        { error: 'An active invitation for this email has already been sent.' },
        { status: 409 }
      );
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    const invitation = await prisma.invitation.create({
      data: {
        email,
        role: role as UserRole,
        token,
        invitedById: caller.id,
        expiresAt,
        status: InvitationStatus.PENDING,
      },
    });

    // Record audit event
    await recordAuditLog({
      actorId: caller.id,
      actorName: caller.fullName,
      actorEmail: caller.email,
      action: 'TEAM_MEMBER_INVITED',
      targetType: 'INVITATION',
      targetId: invitation.id,
      afterJson: { email, role },
    });

    const inviteLink = `${process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'}/invite/${token}`;

    // Dispatch invitation email (awaited for serverless reliability)
    await sendEmail({
      to: email,
      subject: `[ThreatLedger] You are invited to join ThreatLedger CTI (${role})`,
      templateType: 'TEAM_INVITATION',
      idempotencyKey: `invite-${invitation.id}`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #060a12; color: #f1f5f9; padding: 28px; border-radius: 12px; border: 1px solid #1e293b;">
          <h2 style="color: #10b981; margin-top: 0;">ThreatLedger CTI Invitation</h2>
          <p>You have been invited by <strong>${caller.fullName}</strong> to join ThreatLedger as <strong>${role}</strong>.</p>
          <p>Click the button below to complete your account setup (valid for 7 days):</p>
          <p style="margin: 24px 0;">
            <a href="${inviteLink}" style="display: inline-block; padding: 12px 22px; background: #10b981; color: #020617; font-weight: bold; text-decoration: none; border-radius: 8px;">Accept Invitation</a>
          </p>
          <p style="font-size: 12px; color: #94a3b8;">Or copy this link: ${inviteLink}</p>
        </div>
      `,
    }).catch((e) => console.error('[Invite Email Error]:', e));

    return NextResponse.json({
      success: true,
      message: `Invitation generated and emailed to ${email}`,
      invitation: {
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        expiresAt: invitation.expiresAt,
        inviteLink,
      },
    });
  } catch (error: any) {
    if (error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error.message === 'FORBIDDEN') {
      return NextResponse.json({ error: 'Administrative privileges required' }, { status: 403 });
    }

    console.error('[Invite POST] Error:', error);
    return NextResponse.json({ error: 'Failed to create team invitation' }, { status: 500 });
  }
}
