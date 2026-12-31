import type { ApprovalAction, Role } from '@jumlisha/shared';
import type pg from 'pg';
import { offlineApprovalMatches } from './device-keys.js';
import { type ApprovalIn, refuse, tokenMatches } from './sale-check.js';

export interface ApprovalCheck {
  /** The sale, return or shift the approvals are for. */
  targetId: string;
  approvals: readonly ApprovalIn[];
  businessId: string;
  /** Who asked: the seller, the person who started the return, the person closing. */
  askedBy: string;
  deviceId: string;
  /** What must be approved. Each approval found removes its action. */
  needed: Set<ApprovalAction>;
  /**
   * The amount the server works out for each needed action (as in ApprovalAsk). A needed approval
   * for another amount is refused.
   */
  amounts: Partial<Record<ApprovalAction, number>>;
  /** Gets offline_approval, and own_refund when an owner approved a refund they started. */
  flags: string[];
}

/**
 * Every needed approval must be there. An online one carries the server's token for this target
 * and approver. An offline one carries the device's signature with the approver's key for this
 * device; it is kept and the target is flagged. Either way the approver must be a manager or owner
 * now, and only an owner approves what they asked for themselves (rules: canApproveRefund). A
 * cashier approves nothing.
 */
export async function checkApprovals(db: pg.PoolClient, check: ApprovalCheck): Promise<void> {
  const { targetId, businessId, askedBy, deviceId, needed, flags, amounts } = check;
  for (const approval of check.approvals) {
    // An approval for a small refund or discount never covers a larger one. One that is not needed
    // covers nothing, so only its signature is checked.
    if (needed.has(approval.action) && approval.amount !== amounts[approval.action]) throw refuse('not_allowed', 'approval_amount');
    const { rows } = await db.query<{ roles: Role[] }>(
      `select roles from membership where person_id = $1 and status = 'active' and (ends_at is null or ends_at > now())`,
      [approval.approvedBy],
    );
    const roles = rows[0]?.roles ?? [];
    const isOwner = roles.includes('owner');
    const own = approval.approvedBy === askedBy;
    const mayApprove = isOwner || (roles.includes('manager') && !own);
    if (approval.method === 'online') {
      const signed = tokenMatches(approval.token, approval.id, businessId, approval.action, targetId, approval.approvedBy, approval.amount);
      const { rowCount } = await db.query(
        `select from approval where id = $1 and target_id = $2 and action = $3 and approved_by = $4 and method = 'online' and amount = $5`,
        [approval.id, targetId, approval.action, approval.approvedBy, approval.amount],
      );
      if (!signed || !rowCount) throw refuse('not_allowed', 'approval_token');
      if (!mayApprove) throw refuse('not_allowed', 'approval_invalid');
    } else {
      const device = await db.query('select from device where id = $1 and removed_at is null', [deviceId]);
      const signed = await offlineApprovalMatches(
        db, approval.token, approval.id, targetId, approval.action, approval.approvedBy, deviceId, approval.amount,
      );
      if (!signed || !mayApprove || !device.rowCount) throw refuse('not_allowed', 'approval_invalid');
      if (!flags.includes('offline_approval')) flags.push('offline_approval');
    }
    // An owner may approve their own refund; it is recorded and shown under "Needs your attention".
    if (approval.action === 'refund' && own && !flags.includes('own_refund')) flags.push('own_refund');
    needed.delete(approval.action);
  }
  const missing = [...needed];
  if (missing.length) throw refuse('not_allowed', `approval_needed:${missing.join(',')}`);
}

/** Keeps the offline approvals with what they approved. Online ones were kept when given. */
export async function keepOfflineApprovals(
  db: pg.PoolClient, approvals: readonly ApprovalIn[], targetId: string, askedBy: string, deviceId: string, deviceTime: Date,
): Promise<void> {
  for (const approval of approvals.filter((one) => one.method === 'offline')) {
    await db.query(
      `insert into approval (id, business_id, action, target_id, asked_by, approved_by, method, device_id, device_time, amount)
       values ($1, current_business(), $2, $3, $4, $5, 'offline', $6, $7, $8)`,
      [approval.id, approval.action, targetId, askedBy, approval.approvedBy, deviceId, deviceTime, approval.amount],
    );
  }
}
