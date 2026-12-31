/**
 * Phase 1: People. The shapes the app and the server agree on for A1, C1, C2 and A4.
 * Every address is under /api. The session is an httpOnly cookie on the same site as the app.
 */
import type { Role } from './rights.js';

export const PASSWORD_MIN_LENGTH = 10;
export const CODE_LENGTH = 6;
export const CODE_MINUTES = 10;
export const CODE_TRIES = 5;
export const SIGN_IN_TRIES = 5;
export const SIGN_IN_PAUSE_MINUTES = 15;
export const INVITATION_HOURS = 24;
export const LOCK_AFTER_IDLE_MINUTES = 5;
export const UNDO_SECONDS = 6;

/** Only supermarkets in the MVP, decided by Joseph on 30 December 2026. */
export const BUSINESS_KINDS = ['supermarket'] as const;
export type BusinessKind = (typeof BUSINESS_KINDS)[number];
export type Language = 'en' | 'sw';

/** Phone numbers are kept as +255 followed by 9 digits. */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/[\s\-()]/g, '');
  const match = /^(?:\+?255|0)?([67]\d{8})$/.exec(digits);
  return match ? `+255${match[1]}` : null;
}

/** Same message for a wrong person and a wrong password. The app shows the text for `code`. */
export type ErrorCode =
  | 'wrong_sign_in'
  | 'paused'
  | 'wrong_code'
  | 'code_expired'
  | 'too_many_codes'
  | 'weak_password'
  | 'phone_in_use'
  | 'email_in_use'
  | 'invitation_used'
  | 'invitation_expired'
  | 'not_allowed'
  | 'not_signed_in'
  | 'invalid'
  | 'barcode_invalid'
  | 'barcode_in_use'
  | 'category_name_in_use'
  | 'default_category'
  | 'not_found'
  /** The server failed. Try again. */
  | 'server_fault';

export interface ApiError {
  code: ErrorCode;
  /** For `paused`: when tries may start again. */
  retryAt?: string;
  /** For `barcode_in_use`: the product that has the code. */
  productId?: string;
  productName?: string;
  /** For a refused sale: approval_needed:<action>, payments, sale_discount, number_used and so on. */
  reason?: string;
}

// ---- A1 Register ----

/**
 * POST /api/register/start → CodeSent. Sends a code to the email.
 * Codes and links go by email in the MVP, decided by Joseph on 30 December 2026. SMS comes later.
 */
export interface RegisterStart {
  fullName: string;
  email: string;
  /** Optional in the MVP. Signing in with it works once it is saved. */
  phone?: string;
  language: Language;
}

export interface CodeSent {
  challengeId: string;
  /** Where the code went, partly hidden, such as "jo•••@gmail.com". */
  sentTo: string;
}

/** POST /api/codes/check → 204. Tells the app the code is right before the password screen. */
export interface CodeCheck {
  challengeId: string;
  code: string;
}

/** POST /api/register/finish → Me, and sets the session. Creates the business, one branch and till 1. "Other" comes in phase 2. */
export interface RegisterFinish extends CodeCheck {
  password: string;
  businessName: string;
  businessKind: BusinessKind;
  deviceId: string;
}

// ---- C2 Sign in and unlock ----

/** POST /api/sign-in → SignInResult. */
export interface SignIn {
  /** Phone or email. */
  login: string;
  password: string;
  deviceId: string;
}

export type SignInResult =
  | { status: 'signed_in'; me: Me }
  /** A device the person has not used before. Finish with POST /api/sign-in/code. */
  | { status: 'needs_code'; challengeId: string; sentTo: string };

/** POST /api/sign-in/code → Me. */
export type SignInCode = CodeCheck;

/** POST /api/unlock → 204. The person already signed in on this device types the password again. */
export interface Unlock {
  password: string;
}

/** POST /api/sign-out → 204. Ends the session on the server. */

/** POST /api/business → Me. Chooses which business the session works in. */
export interface ChooseBusiness {
  businessId: string;
}

// ---- Who is signed in ----

/** GET /api/me → Me, or 401. */
export interface Me {
  person: { id: string; fullName: string; phone: string | null; email: string; language: Language };
  /** Every business the person belongs to and is active in. */
  businesses: {
    id: string;
    name: string;
    roles: Role[];
    /**
     * This device was removed from that business. The person signs in again on it as a new device
     * (the app makes a new device id and asks for the email code), and it can then be made a till again.
     */
    deviceRemoved?: true;
  }[];
  /** Businesses where a manager or owner role waits for an owner to confirm it. */
  waiting: { id: string; name: string; roles: Role[] }[];
  /** Null until one is chosen when there is more than one. */
  current: CurrentBusiness | null;
}

export interface CurrentBusiness {
  id: string;
  name: string;
  kind: BusinessKind;
  isLive: boolean;
  roles: Role[];
  /** For the cashier role, 0 to 100. */
  discountLimitPercent: number;
  /** For an onboarding helper: when access ends. The device also stops offline at this time. */
  endsAt: string | null;
}

// ---- C1 Invitations ----

/** POST /api/invitations → InvitationSent. Sends an email with the link. */
export interface InvitationNew {
  /** An email in the MVP. A phone is refused until SMS comes. */
  contact: string;
  roles: Role[];
  /** Only for an onboarding helper. */
  endsAt?: string;
}

export interface InvitationSent {
  id: string;
  expiresAt: string;
}

/**
 * GET /api/invitations/:token → InvitationView. Seen before sign-in, so it never names staff.
 * Refused with invitation_used or invitation_expired.
 */
export interface InvitationView {
  businessName: string;
  roles: Role[];
  /** True if the contact already has an account: show Sign in, never registration. */
  hasAccount: boolean;
}

/** POST /api/invitations/:token/register → CodeSent. For a contact without an account. */
export interface InvitationRegisterStart {
  fullName: string;
  /** Optional, as in RegisterStart. The code goes to the invited email. */
  phone?: string;
  language: Language;
}

/** POST /api/invitations/:token/register/finish → Me, and sets the session. */
export interface InvitationRegisterFinish extends CodeCheck {
  password: string;
  deviceId: string;
}

/** POST /api/invitations/:token/accept → Me. The signed-in person joins. */

// ---- A4 People and roles ----

/**
 * waiting: accepted a manager or owner role, and waits until an owner confirms.
 * invited: has a link that is not used yet.
 */
export type MemberStatus = 'active' | 'waiting' | 'invited' | 'removed';

/** GET /api/people → Member[]. Only for people who may invite. */
export interface Member {
  /** The membership id, or the invitation id when status is invited. */
  id: string;
  fullName: string | null;
  contact: string;
  roles: Role[];
  status: MemberStatus;
  endsAt: string | null;
  isYou: boolean;
}

/** PUT /api/people/:id/roles → Member. Attach or detach. An empty list removes the person. */
export interface RolesChange {
  roles: Role[];
  /** Required when roles include onboarding_helper. Cleared when that role is removed. */
  endsAt?: string;
}

/** POST /api/people/:id/confirm → Member. An owner confirms a waiting manager or owner. */
export interface ConfirmMember {
  password: string;
}

/** GET /api/roles → RoleSetting[]. PUT /api/roles/:role → RoleSetting, owner only. */
export interface RoleSetting {
  role: Role;
  /** Only cashier has a limit in the MVP. Null means no limit. */
  discountLimitPercent: number | null;
}

/** Who may attach which role. A manager attaches cashier and stock keeper only. */
export function canAttach(by: readonly Role[], role: Role): boolean {
  if (by.includes('owner')) return true;
  return by.includes('manager') && (role === 'cashier' || role === 'stock_keeper');
}

/** Manager and owner roles wait for an owner to confirm them with a password. */
export function needsOwnerConfirm(roles: readonly Role[]): boolean {
  return roles.includes('manager') || roles.includes('owner');
}

// ---- C3 Forgotten password, and other flows added by Joseph on 31 December 2026 ----

/**
 * POST /api/password/forgot → PasswordResetStarted. Always answers the same way, whether or not
 * the email or phone has an account, so nobody can find out. A code is emailed only when it does.
 */
export interface PasswordForgot {
  login: string;
  language: Language;
}

export interface PasswordResetStarted {
  challengeId: string;
}

/**
 * POST /api/password/reset → Me, and sets the session on this device. Every other session of the
 * person ends, and the device counts as known. Refused with wrong_code, code_expired or weak_password.
 */
export interface PasswordReset extends CodeCheck {
  password: string;
  deviceId: string;
}

/**
 * POST /api/codes/again → CodeSent. Sends a new code for the same challenge, at most once a minute
 * (too_many_codes with retryAt otherwise). Works for registering, a new device, invitations and resets.
 */
export interface CodeAgain {
  challengeId: string;
}

/** Seconds to wait before a new code can be asked for. */
export const CODE_AGAIN_SECONDS = 60;

/** POST /api/invitations/:token/decline → 204. The link stops working. Needs no account. */

/** POST /api/sessions/end-others → 204. Signs the person out on every other device. */
