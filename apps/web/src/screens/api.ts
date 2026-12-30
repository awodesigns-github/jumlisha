/**
 * A small typed client for the phase 1 addresses in packages/shared/src/people.ts.
 * The session is an httpOnly cookie on the same site, so nothing about it is kept here.
 */
import type {
  ApiError,
  ChooseBusiness,
  CodeCheck,
  CodeSent,
  ConfirmMember,
  ErrorCode,
  InvitationNew,
  InvitationRegisterFinish,
  InvitationRegisterStart,
  InvitationSent,
  InvitationView,
  Me,
  Member,
  RegisterFinish,
  RegisterStart,
  Role,
  RoleSetting,
  RolesChange,
  SignIn,
  SignInCode,
  SignInResult,
  Unlock,
} from '@jumlisha/shared';
import type { ShownError } from '../ui/text';

const ERROR_CODES: readonly ErrorCode[] = [
  'wrong_sign_in', 'paused', 'wrong_code', 'code_expired', 'too_many_codes', 'weak_password', 'phone_in_use',
  'invitation_used', 'invitation_expired', 'not_allowed', 'not_signed_in', 'invalid', 'server_fault',
];

/** Thrown for every refusal. `code` picks the text to show. */
export class ApiFailure extends Error {
  constructor(
    readonly code: ShownError,
    readonly status: number,
    readonly retryAt?: string,
  ) {
    super(code);
  }
}

async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure('offline', 0);
  }
  if (response.status === 204) return undefined as T;
  if (response.ok) return (await response.json()) as T;
  let error: Partial<ApiError> = {};
  try {
    error = (await response.json()) as Partial<ApiError>;
  } catch {
    // Not JSON: keep the status only.
  }
  const code: ShownError =
    error.code && ERROR_CODES.includes(error.code) ? error.code : response.status === 401 ? 'not_signed_in' : response.status === 403 ? 'not_allowed' : 'unknown';
  throw new ApiFailure(code, response.status, error.retryAt);
}

const token = (value: string) => encodeURIComponent(value);

export const api = {
  // A1
  registerStart: (body: RegisterStart) => call<CodeSent>('POST', '/register/start', body),
  checkCode: (body: CodeCheck) => call<void>('POST', '/codes/check', body),
  registerFinish: (body: RegisterFinish) => call<Me>('POST', '/register/finish', body),
  // C2
  signIn: (body: SignIn) => call<SignInResult>('POST', '/sign-in', body),
  signInCode: (body: SignInCode) => call<Me>('POST', '/sign-in/code', body),
  unlock: (body: Unlock) => call<void>('POST', '/unlock', body),
  signOut: () => call<void>('POST', '/sign-out'),
  chooseBusiness: (body: ChooseBusiness) => call<Me>('POST', '/business', body),
  me: () => call<Me>('GET', '/me'),
  // C1
  invitation: (value: string) => call<InvitationView>('GET', `/invitations/${token(value)}`),
  invitationRegister: (value: string, body: InvitationRegisterStart) => call<CodeSent>('POST', `/invitations/${token(value)}/register`, body),
  invitationRegisterFinish: (value: string, body: InvitationRegisterFinish) => call<Me>('POST', `/invitations/${token(value)}/register/finish`, body),
  acceptInvitation: (value: string) => call<Me>('POST', `/invitations/${token(value)}/accept`),
  invite: (body: InvitationNew) => call<InvitationSent>('POST', '/invitations', body),
  // A4
  people: () => call<Member[]>('GET', '/people'),
  changeRoles: (id: string, roles: Role[]) => call<Member>('PUT', `/people/${token(id)}/roles`, { roles } satisfies RolesChange),
  confirmMember: (id: string, body: ConfirmMember) => call<Member>('POST', `/people/${token(id)}/confirm`, body),
  roles: () => call<RoleSetting[]>('GET', '/roles'),
  changeRole: (setting: RoleSetting) => call<RoleSetting>('PUT', `/roles/${token(setting.role)}`, setting),
};

/** The device id, made once and kept in this browser. */
export function deviceId(): string {
  const KEY = 'jumlisha.deviceId';
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
  }
  return id;
}

/** Turns any thrown value into an ApiFailure. */
export function asFailure(error: unknown): ApiFailure {
  return error instanceof ApiFailure ? error : new ApiFailure('unknown', 0);
}
