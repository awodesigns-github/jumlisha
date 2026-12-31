/**
 * A small typed client for the addresses in packages/shared/src/people.ts and products.ts.
 * The session is an httpOnly cookie on the same site, so nothing about it is kept here.
 */
import type {
  ApiError,
  BarcodeFound,
  BarcodeNew,
  BusinessDetails,
  CountReasons,
  ExportFile,
  ShiftClose,
  ShiftCount,
  ShiftCounted,
  ShiftState,
  ApprovalAsk,
  ApprovalToken,
  StockSummary,
  DeviceRow,
  Till,
  SaleDetail,
  SalesPage,
  Today,
  Category,
  CategoryChange,
  CategoryNew,
  ChooseBusiness,
  CodeAgain,
  CodeCheck,
  CodeSent,
  ConfirmMember,
  Delivery,
  ImportBatch,
  ImportNew,
  ImportResult,
  ImportRow,
  PriceDecision,
  PriceSuggestion,
  StockCorrection,
  StockMovement,
  StockPage,
  SwitchList,
  ErrorCode,
  InvitationNew,
  InvitationRegisterFinish,
  InvitationRegisterStart,
  InvitationSent,
  InvitationView,
  Me,
  Member,
  PasswordForgot,
  PasswordReset,
  PasswordResetStarted,
  PriceChange,
  Product,
  ProductChange,
  ProductNew,
  ProductPage,
  RegisterFinish,
  RegisterStart,
  Role,
  RoleSetting,
  RolesChange,
  SignIn,
  SignInCode,
  SignInResult,
  Unlock,
  Variant,
} from '@jumlisha/shared';
import type { ShownError } from '../ui/text';

const ERROR_CODES: readonly ErrorCode[] = [
  'wrong_sign_in', 'paused', 'wrong_code', 'code_expired', 'too_many_codes', 'weak_password', 'phone_in_use', 'email_in_use',
  'invitation_used', 'invitation_expired', 'not_allowed', 'not_signed_in', 'invalid', 'server_fault',
  'barcode_invalid', 'barcode_in_use', 'category_name_in_use', 'default_category', 'not_found',
];

/** Thrown for every refusal. `code` picks the text to show. */
export class ApiFailure extends Error {
  constructor(
    readonly code: ShownError,
    readonly status: number,
    readonly retryAt?: string,
    /** For barcode_in_use: the product that has the code. */
    readonly productId?: string,
    readonly productName?: string,
    /** The server's reason for a refusal, such as real_sale or switch_not_ready. */
    readonly reason?: string,
    /** For open_shift when removing a device: its till's shifts not closed yet. */
    readonly shiftIds?: string[],
  ) {
    super(code);
  }
}

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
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
  const extra = error as { shiftIds?: unknown };
  const shiftIds = Array.isArray(extra.shiftIds) ? extra.shiftIds.filter((one): one is string => typeof one === 'string') : undefined;
  throw new ApiFailure(code, response.status, error.retryAt, error.productId, error.productName, typeof error.reason === 'string' ? error.reason : undefined, shiftIds);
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
  // C3
  passwordForgot: (body: PasswordForgot) => call<PasswordResetStarted>('POST', '/password/forgot', body),
  passwordReset: (body: PasswordReset) => call<Me>('POST', '/password/reset', body),
  codeAgain: (body: CodeAgain) => call<CodeSent>('POST', '/codes/again', body),
  declineInvitation: (value: string) => call<void>('POST', `/invitations/${token(value)}/decline`),
  endOtherSessions: () => call<void>('POST', '/sessions/end-others'),
  // A4
  people: () => call<Member[]>('GET', '/people'),
  changeRoles: (id: string, roles: Role[]) => call<Member>('PUT', `/people/${token(id)}/roles`, { roles } satisfies RolesChange),
  confirmMember: (id: string, body: ConfirmMember) => call<Member>('POST', `/people/${token(id)}/confirm`, body),
  roles: () => call<RoleSetting[]>('GET', '/roles'),
  changeRole: (setting: RoleSetting) => call<RoleSetting>('PUT', `/roles/${token(setting.role)}`, setting),
  // E3
  categories: () => call<Category[]>('GET', '/categories'),
  addCategory: (body: CategoryNew) => call<Category>('POST', '/categories', body),
  changeCategory: (id: string, body: CategoryChange) => call<Category>('PUT', `/categories/${token(id)}`, body),
  deleteCategory: (id: string) => call<void>('DELETE', `/categories/${token(id)}`),
  // E1
  productPage: (since?: string) => call<ProductPage>('GET', since ? `/products?since=${token(since)}` : '/products'),
  product: (id: string) => call<Product>('GET', `/products/${token(id)}`),
  addProduct: (body: ProductNew) => call<Product>('POST', '/products', body),
  changeProduct: (id: string, body: ProductChange) => call<Product>('PUT', `/products/${token(id)}`, body),
  changePrice: (variantId: string, body: PriceChange) => call<Variant>('POST', `/variants/${token(variantId)}/price`, body),
  // E2
  addBarcode: (productId: string, body: BarcodeNew) => call<Product>('POST', `/products/${token(productId)}/barcodes`, body),
  removeBarcode: (productId: string, code: string) => call<void>('DELETE', `/products/${token(productId)}/barcodes/${token(code)}`),
  barcode: (code: string) => call<BarcodeFound>('GET', `/barcodes/${token(code)}`),
  // E4. Counts go through the device (offline/count-store.ts), never from here.
  /** The stock of one shelf: how a helper reads stock during a shelf check. */
  shelfStock: (categoryId: string) => call<StockPage>('GET', `/stock?categoryId=${token(categoryId)}`),
  movements: (variantId: string) => call<StockMovement[]>('GET', `/stock/${token(variantId)}/movements`),
  /** 7.6: sums per reason over the last days. */
  stockSummary: (variantId: string, days = 30) => call<StockSummary>('GET', `/stock/${token(variantId)}/summary?days=${days}`),
  /** 7.5: why each difference, only after the count is accepted (accepting needs internet already). */
  countReasons: (countId: string, body: CountReasons) => call<void>('POST', `/counts/${token(countId)}/reasons`, body),
  receive: (body: Delivery) => call<void>('POST', '/deliveries', body),
  correct: (body: StockCorrection) => call<void>('POST', '/stock/corrections', body),
  // A2
  importList: (body: ImportNew) => call<ImportResult>('POST', '/imports', body),
  imports: () => call<ImportBatch[]>('GET', '/imports'),
  fixImportRow: (id: string, row: number, body: ImportRow) => call<ImportResult>('POST', `/imports/${token(id)}/rows/${row}`, body),
  importWaiting: (id: string) => call<ImportResult['waiting']>('GET', `/imports/${token(id)}/waiting`),
  undoImport: (id: string) => call<void>('POST', `/imports/${token(id)}/undo`),
  /** The address of the product list as CSV, for a plain download link. Owner only. */
  exportAddress: '/api/products/export.csv',
  // A3. Shelf checks go through the device (offline/shelf-store.ts).
  priceSuggestions: () => call<PriceSuggestion[]>('GET', '/price-suggestions'),
  decidePrice: (id: string, body: PriceDecision) => call<void>('POST', `/price-suggestions/${token(id)}`, body),
  switchList: () => call<SwitchList>('GET', '/switch'),
  startSelling: () => call<void>('POST', '/switch/start'),
  // A5. Returns, cash and closing go through the device (offline/day-store.ts), never from here.
  today: (date?: string, includeSeen = false) => {
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (includeSeen) params.set('includeSeen', 'true');
    const text = params.toString();
    return call<Today>('GET', text ? `/today?${text}` : '/today');
  },
  /** "Mark as seen" or "Mark as checked": kept as a record. */
  markSeen: (id: string) => call<void>('POST', `/attention/${token(id)}/seen`),
  /**
   * A till stranded on a removed device: only its owner counts and closes it, from Today, online.
   * The till's own device goes through day-store instead.
   */
  countStranded: (shiftId: string, body: ShiftCount) => call<ShiftCounted>('POST', `/shifts/${token(shiftId)}/count`, body),
  /** Where a shift stands; the expected amount only once it is counted. */
  shiftState: (shiftId: string) => call<ShiftState>('GET', `/shifts/${token(shiftId)}`),
  approve: (body: ApprovalAsk) => call<ApprovalToken>('POST', '/approvals', body),
  closeStranded: (shiftId: string, body: ShiftClose) => call<void>('POST', `/shifts/${token(shiftId)}/close`, body),
  sales: (query: { from?: string; to?: string; tillId?: string; cursor?: string }) => {
    const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])));
    const text = params.toString();
    return call<SalesPage>('GET', text ? `/sales?${text}` : '/sales');
  },
  sale: (id: string) => call<SaleDetail>('GET', `/sales/${token(id)}`),
  // A6
  business: () => call<BusinessDetails>('GET', '/business'),
  changeBusiness: (body: BusinessDetails) => call<void>('PUT', '/business', body),
  devices: () => call<DeviceRow[]>('GET', '/devices'),
  /** Makes another device of the business a till, or answers the till it already is. Owner or manager. */
  makeTill: (id: string, name?: string) => call<Till>('POST', `/devices/${token(id)}/till`, name ? { name } : {}),
  /** 409 with reason open_shift when its till is not closed: the owner confirms with { confirm: true }. */
  removeDevice: (id: string, confirm = false) => call<void>('DELETE', `/devices/${token(id)}`, confirm ? { confirm: true } : undefined),
  /** Everything as CSV files in one zip, for a plain download link. Owner only; the server records it. */
  everythingAddress: '/api/export.zip',
  /** One file of it alone (9.8). */
  fileAddress: (file: ExportFile, period?: { from: string; to: string }) =>
    `/api/export/${token(file)}.csv${period ? `?from=${token(period.from)}&to=${token(period.to)}` : ''}`,
};

/** The device id, made once and kept in this browser. */
/**
 * Forgets this device's id, so the next sign-in is a new device: for a device the business removed,
 * which stays removed under its old id. The next sign-in asks for the email code again.
 */
export function newDeviceId(): void {
  localStorage.setItem('jumlisha.deviceId', crypto.randomUUID());
}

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
