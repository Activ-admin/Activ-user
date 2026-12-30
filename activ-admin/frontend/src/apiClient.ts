import axios from 'axios';

const normalizeBaseUrl = (url: string) => url.replace(/\/+$/, '');

const BASE_URL = normalizeBaseUrl(
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:3000/api/v1',
);
const WEBSITE_API_BASE_URL = normalizeBaseUrl(
  import.meta.env.VITE_WEBSITE_API_BASE_URL || `${BASE_URL}/website`,
);

export const apiClient = axios.create({
  baseURL: BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

let refreshPromise: Promise<string | null> | null = null;

export type CouponInput = {
  code: string;
  percentOff: number | null;
  amountOffPaise: number | null;
  minBookingPaise: number;
  startsAt: string;
  endsAt: string;
  maxRedemptions: number | null;
  perUserLimit: number;
  discountFunding?: string;
  partnerFundingBps: number | null;
};
export type Coupon = Omit<CouponInput, 'amountOffPaise' | 'minBookingPaise'> & {
  id: string;
  status: 'ACTIVE' | 'INACTIVE';
  discountFunding: string;
  minBookingPaise: string;
  amountOffPaise: string | null;
  _count: { redemptions: number };
};
export type Redemption = {
  id: string; createdAt: string; userId: string; userName?: string;
  bookingCode?: string; status?: string; discountPaise?: string;
};

export type RatingsResponse = {
  venues: { id: string; name: string; city: string; count: number; average: number }[];
  items: {
    id: string; venueId: string; rating: number; body: string | null;
    userName: string | null; bookingCode: string; createdAt: string;
  }[];
};

export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';
export type SupportTicket = {
  id: string;
  subject: string;
  message: string;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  user: { id: string; name: string | null; email: string | null; phoneE164: string | null };
  booking: { id: string; publicCode: string; status?: string } | null;
};

type ListResponse<T = any> = {
  items: T[];
  total: number;
};

type LoginResponse = {
  accessToken: string;
  refreshToken: string;
};

export type WebsiteContact = {
  id: string;
  fullName: string;
  email: string;
  phone?: string;
  message: string;
  createdAt: string;
};

type ContentItem = {
  id: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  publishedAt: string | null;
  updatedAt: string;
};
export type AppFaq = ContentItem & { question: string; answer: string; sortOrder: number };
export type AppPolicy = ContentItem & { type: string; version: string; title: string };

export type WebsiteFaq = {
  id: string;
  category: string;
  question: string;
  answer: string;
};

export type WebsiteSocialLinks = Record<
  'instagram' | 'linkedin' | 'facebook' | 'youtube' | 'x',
  string
>;

export type WebsiteAdminProfile = {
  name: string;
  email: string;
  role: string;
};

export type AuditLogItem = {
  id: string;
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeJson?: unknown;
  afterJson?: unknown;
  createdAt: string;
  actor?: {
    id: string;
    name?: string | null;
    email?: string | null;
    phoneE164?: string | null;
    isAdmin?: boolean;
  } | null;
};

export type NotificationItem = {
  id: string;
  userId: string;
  bookingId?: string | null;
  type: string;
  title: string;
  body: string;
  status: 'PENDING' | 'SENT' | 'FAILED';
  readAt?: string | null;
  createdAt: string;
  sentAt?: string | null;
  user?: {
    id: string;
    name?: string | null;
    email?: string | null;
    phoneE164?: string | null;
  } | null;
  booking?: {
    id: string;
    publicCode: string;
  } | null;
};

export type NotificationStats = {
  devices: number;
  total: number;
  sent: number;
  failed: number;
  pending: number;
  unread: number;
};

export type AdminSettingsProfile = {
  id: string;
  name?: string | null;
  email?: string | null;
  phoneE164?: string | null;
  isAdmin: boolean;
  role: string;
  status: string;
  activeSessions: number;
  preferences?: {
    emailNotifications?: boolean;
    darkMode?: boolean;
    [key: string]: unknown;
  };
  createdAt?: string;
  updatedAt?: string;
};

export type FinancialLedgerReport = {
  grossCustomerCollections: string;
  customerRefunds: string;
  netCustomerCollections: string;
  grossPartnerCommission: string;
  commissionReversals: string;
  netPartnerCommission: string;
  customerPlatformFees: string;
  platformFeeReversals: string;
  grossActivFeeRevenue: string;
  netActivFeeRevenue: string;
  commissionGst: string;
  platformFeeGst: string;
  gstReversals: string;
  netGstLiability: string;
  gstComponents: {
    customer: { cgst: string; sgst: string; igst: string; utgst: string };
    partner: { cgst: string; sgst: string; igst: string; utgst: string };
  };
  gstClassifications: { customerB2C: string; partnerB2B: string; partnerB2C: string };
  partnerEntitlement: string;
  platformFundedDiscounts: string;
  gatewayExpenses: string;
  payoutExpenses: string;
  tdsWithheld: string;
  pendingStatutoryGstReconciliation: string;
  reconciliation: {
    residualPaise: string;
    basis: string;
    components: Array<{ key: string; label: string; amountPaise: string }>;
    notes: string[];
  };
  reportingNotes: string[];
};

export type FinancialOperations = {
  settlements: Array<{ status: string; provider: string; mode: string; count: string; amountPaise: string; grossEntitlementPaise: string; tdsRateBps: number | null; tdsPaise: string; netPayoutPaise: string }>;
  payouts: Array<{ status: string; provider: string; mode: string; count: string }>;
  settlementMetrics: {
    heldCount: number; heldAmountPaise: string;
    pendingCount: number; pendingAmountPaise: string;
    processingCount: number; processingAmountPaise: string;
    completedCount: number; completedAmountPaise: string;
    failedCount: number; failedAmountPaise: string;
  };
  payoutMetrics: { processingCount: number; confirmedCount: number; failedCount: number };
  unallocatedPartnerEntitlementPaise: string;
};

const dataRequest = <T>(request: Promise<unknown>) => request as Promise<T>;

const websiteRequest = async <T>(
  path: string,
  init?: RequestInit,
): Promise<T> => {
  const endpointPath = path.startsWith('/') ? path : `/${path}`;
  const token = localStorage.getItem('admin_access_token');
  const response = await fetch(`${WEBSITE_API_BASE_URL}${endpointPath}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || 'Website admin request failed');
  }
  return (data?.data ?? data) as T;
};

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('admin_access_token');
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => {
    return response.data?.data ?? response.data;
  },
  async (error) => {
    const originalRequest = error.config;
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
      try {
        refreshPromise ??= refreshAdminToken();
        const newAccess = await refreshPromise.finally(() => {
          refreshPromise = null;
        });

        if (newAccess) {
          originalRequest.headers.Authorization = `Bearer ${newAccess}`;
          const retryRes = await axios(originalRequest);
          return retryRes.data?.data ?? retryRes.data;
        }
      } catch (e) {
        localStorage.removeItem('admin_access_token');
        localStorage.removeItem('admin_refresh_token');
        window.location.href = '/login';
      }
    }

    // Format error message
    let message = 'Request failed';
    const errData = error.response?.data;
    if (errData) {
      if (
        errData.error &&
        Array.isArray(errData.error) &&
        errData.error.length > 0
      ) {
        const first = errData.error[0];
        if (first.constraints) {
          message = Object.values(first.constraints)[0] as string;
        } else if (first.message) {
          message = first.message;
        } else if (typeof first === 'string') {
          message = first;
        }
      } else if (errData.message) {
        message = errData.message;
      }
    }
    return Promise.reject(new Error(message));
  }
);

async function refreshAdminToken(): Promise<string | null> {
  const refreshToken = localStorage.getItem('admin_refresh_token');
  if (!refreshToken) return null;

  const { data } = await axios.post(`${BASE_URL}/auth/token/refresh`, {
    refreshToken,
  });
  const newAccess = data?.data?.accessToken ?? data?.accessToken;
  const newRefresh = data?.data?.refreshToken ?? data?.refreshToken;

  if (!newAccess) return null;
  localStorage.setItem('admin_access_token', newAccess);
  if (newRefresh) localStorage.setItem('admin_refresh_token', newRefresh);
  return newAccess;
}

export const AdminApi = {
  // Auth
  login: (email: string, password: string) => dataRequest<LoginResponse>(apiClient.post('/admin/auth/login', { email, password })),
  
  // Dashboard
  getDashboardOverview: () => dataRequest<any>(apiClient.get('/admin/dashboard/overview')),
  getDashboardRevenue: (days: number = 30) => dataRequest<any[]>(apiClient.get(`/admin/dashboard/revenue?days=${days}`)),
  getDashboardBookings: (days: number = 30) => dataRequest<any[]>(apiClient.get(`/admin/dashboard/bookings?days=${days}`)),
  getFinancialLedgerReport: () => dataRequest<FinancialLedgerReport>(apiClient.get('/admin/finance/ledger-report')),
  getFinancialOperations: () => dataRequest<FinancialOperations>(apiClient.get('/admin/finance/operations')),

  // Users
  getUsers: (params?: any) => dataRequest<ListResponse>(apiClient.get('/admin/users', { params })),
  getUserDetails: (id: string) => dataRequest<any>(apiClient.get(`/admin/users/${id}`)),
  updateUserStatus: (id: string, status: string) => dataRequest<any>(apiClient.patch(`/admin/users/${id}/status`, { status })),
  updateUserRole: (id: string, role: string | null) => dataRequest<any>(apiClient.patch(`/admin/users/${id}/role`, { role })),
  revokeUserSessions: (id: string) => dataRequest<any>(apiClient.post(`/admin/users/${id}/revoke-sessions`)),

  // Bookings
  getBookings: (params?: any) => dataRequest<ListResponse>(apiClient.get('/admin/bookings', { params })),
  getBookingDetails: (id: string) => dataRequest<any>(apiClient.get(`/admin/bookings/${id}`)),
  getBookingCancellationPreview: (id: string) => dataRequest<any>(apiClient.get(`/admin/bookings/${id}/cancellation-preview`)),
  cancelBooking: (id: string, reason: string, acceptChangedOutcome = false) => dataRequest<any>(apiClient.post(`/admin/bookings/${id}/cancel`, { reason, acceptChangedOutcome })),
  initiateBookingRefund: (id: string, payload: { amountPaise: number; paymentId?: string; reason?: string; status?: string; providerRef?: string }) => dataRequest<any>(apiClient.post(`/admin/bookings/${id}/refunds`, payload)),
  updateBookingRefund: (bookingId: string, refundId: string, payload: { amountPaise?: number; reason?: string; status?: string; providerRef?: string }) => dataRequest<any>(apiClient.patch(`/admin/bookings/${bookingId}/refunds/${refundId}`, payload)),

  // Venues
  getVenues: (params?: any) => dataRequest<ListResponse>(apiClient.get('/admin/venues', { params })),
  getPlatformFees: (params?: { search?: string; page?: number; limit?: number }) => dataRequest<any>(apiClient.get('/admin/platform-fees/venues', { params })),
  getPlatformFeeHistory: (venueId: string) => dataRequest<any>(apiClient.get(`/admin/platform-fees/venues/${venueId}/history`)),
  getPlatformFeePreview: (venueId: string) => dataRequest<any>(apiClient.get(`/admin/platform-fees/venues/${venueId}/preview`)),
  publishPlatformFee: (venueId: string, payload: { rateBps: number; effectiveFrom?: string; reason: string }) => dataRequest<any>(apiClient.post(`/admin/platform-fees/venues/${venueId}`, payload)),
  resetPlatformFee: (venueId: string, payload: { mode: 'current' | 'all'; reason: string }) => dataRequest<any>(apiClient.delete(`/admin/platform-fees/venues/${venueId}/current`, { data: payload })),
  getVenueDetails: (id: string) => dataRequest<any>(apiClient.get(`/admin/venues/${id}`)),
  updateVenue: (id: string, payload: any) => dataRequest<any>(apiClient.patch(`/admin/venues/${id}`, payload)),
  updateVenueStatus: (id: string, status: string) => dataRequest<any>(apiClient.patch(`/admin/venues/${id}/status`, { status })),
  addVenueImage: (id: string, payload: { url: string; caption?: string; sortOrder?: number; isPrimary?: boolean; metadata?: any }) => dataRequest<any>(apiClient.post(`/admin/venues/${id}/images`, payload)),
  uploadVenueImage: (id: string, form: FormData) => dataRequest<any>(apiClient.post(`/admin/venues/${id}/images`, form, { headers: { 'Content-Type': 'multipart/form-data' } })),
  updateVenueImage: (venueId: string, imageId: string, payload: { url?: string; caption?: string; sortOrder?: number; isPrimary?: boolean; metadata?: any }) => dataRequest<any>(apiClient.patch(`/admin/venues/${venueId}/images/${imageId}`, payload)),
  replaceVenueImage: (venueId: string, imageId: string, form: FormData) => dataRequest<any>(apiClient.patch(`/admin/venues/${venueId}/images/${imageId}`, form, { headers: { 'Content-Type': 'multipart/form-data' } })),
  deleteVenueImage: (venueId: string, imageId: string) => dataRequest<any>(apiClient.delete(`/admin/venues/${venueId}/images/${imageId}`)),
  updateVenueFacility: (venueId: string, facilityId: string, payload: { name?: string; capacity?: number; activityId?: string }) => dataRequest<any>(apiClient.patch(`/admin/venues/${venueId}/facilities/${facilityId}`, payload)),
  addVenueActivity: (venueId: string, activityId: string) => dataRequest<any>(apiClient.post(`/admin/venues/${venueId}/activities/${activityId}`)),
  removeVenueActivity: (venueId: string, activityId: string) => dataRequest<any>(apiClient.delete(`/admin/venues/${venueId}/activities/${activityId}`)),

  // Payments & Refunds
  getPaymentDetails: (id: string) => dataRequest<any>(apiClient.get(`/admin/payments/${id}`)),
  getPayments: (params?: any) => dataRequest<ListResponse>(apiClient.get('/admin/payments', { params })),
  getRefunds: (params?: any) => dataRequest<ListResponse>(apiClient.get('/admin/refunds', { params })),

  getRatings: (params: { page: number; limit: number; venueId?: string }) =>
    dataRequest<RatingsResponse>(apiClient.get('/admin/ratings', { params })),

  // Support
  getSupportTickets: (params?: { page: number; limit: number; status?: TicketStatus }) => dataRequest<ListResponse<SupportTicket>>(apiClient.get('/admin/support/tickets', { params })),
  getSupportTicket: (id: string) => dataRequest<SupportTicket>(apiClient.get(`/admin/support/tickets/${id}`)),
  updateTicketStatus: (id: string, status: TicketStatus) => dataRequest<Pick<SupportTicket, 'id' | 'status'>>(apiClient.patch(`/admin/support/tickets/${id}/status`, { status })),

  // Content/Catalog
  getCoupons: (params?: {page: number; limit: number}) => dataRequest<ListResponse<Coupon>>(apiClient.get('/admin/coupons', { params })),
  saveCoupon: (data: CouponInput, id?: string) => id
    ? apiClient.patch('/admin/coupons/' + id, data)
    : apiClient.post('/admin/coupons', data),
  setCouponStatus: (id: string, status: Coupon['status']) =>
    apiClient.patch(`/admin/coupons/${id}/status`, {status}),
  getCouponHistory: (id: string, page: number) =>
    dataRequest<ListResponse<Redemption>>(apiClient.get(`/admin/coupons/${id}/redemptions`, {params: {page, limit: 10}})),
  getFaqs: () => dataRequest<AppFaq[]>(apiClient.get('/admin/content/faqs')),
  getPolicies: () => dataRequest<AppPolicy[]>(apiClient.get('/admin/content/policies')),
  getPolicy: (id: string) => dataRequest<AppPolicy & { body: string }>(apiClient.get('/admin/content/policies/' + id)),
  savePolicy: (data: Pick<AppPolicy, 'type' | 'title' | 'version'> & { body: string }, id?: string) =>
    id ? apiClient.patch('/admin/content/policies/' + id, data) : apiClient.post('/admin/content/policies', data),
  saveFaq: (data: Pick<AppFaq, 'question' | 'answer' | 'sortOrder'>, id?: string) =>
    id ? apiClient.patch('/admin/content/faqs/' + id, data) : apiClient.post('/admin/content/faqs', data),
  setContentStatus: (kind: 'faqs' | 'policies', id: string, status: 'PUBLISHED' | 'ARCHIVED') =>
    apiClient.patch(`/admin/content/${kind}/${id}/status`, { status }),

  // Notifications
  getNotifications: (params?: {
    search?: string;
    status?: string;
    type?: string;
    page?: number;
    limit?: number;
  }) => dataRequest<ListResponse<NotificationItem>>(apiClient.get('/admin/notifications', { params })),
  getNotificationStats: () => dataRequest<NotificationStats>(apiClient.get('/admin/notifications/stats')),
  broadcastNotification: (payload: {
    title: string;
    body: string;
    all?: boolean;
    userIds?: string[];
  }) => dataRequest<{ created?: number; pushed?: number; scheduled?: number; sent?: number }>(
    apiClient.post('/admin/notifications/broadcast', payload),
  ),

  // Audit Logs
  getAuditLogs: (params?: {
    search?: string;
    action?: string;
    entityType?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }) => dataRequest<ListResponse<AuditLogItem>>(apiClient.get('/admin/audit-logs', { params })),


  // Settings
  getSettingsProfile: () => dataRequest<AdminSettingsProfile>(apiClient.get('/admin/settings/profile')),
  updateSettingsProfile: (payload: {
    name?: string;
    preferences?: { emailNotifications?: boolean; darkMode?: boolean };
  }) => dataRequest<AdminSettingsProfile>(apiClient.patch('/admin/settings/profile', payload)),
  changeSettingsPassword: (payload: { currentPassword: string; newPassword: string }) =>
    dataRequest<{ updated: boolean; revokedOtherSessions: number }>(
      apiClient.post('/admin/settings/change-password', payload),
    ),
  revokeOtherSessions: () =>
    dataRequest<{ revokedCount: number }>(apiClient.post('/admin/settings/revoke-other-sessions')),

  // Helpers
  getExportUrl: (path: string, params?: Record<string, string>) => {
    const query = new URLSearchParams(params || {}).toString();
    return `${BASE_URL}${path}${query ? '?' + query : ''}`;
  },
  downloadCsv: async (path: string, filename: string, params?: Record<string, string>) => {
    const url = AdminApi.getExportUrl(path, params);
    const token = localStorage.getItem('admin_access_token');
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }});
    if (res.ok) {
      const blob = await res.blob();
      const objectUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(objectUrl);
    }
  }
};

const toArray = <T>(res: unknown, key?: string): T[] => {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === 'object') {
    const obj = res as Record<string, unknown>;
    if (key && Array.isArray(obj[key])) return obj[key] as T[];
    if (Array.isArray(obj.items)) return obj.items as T[];
    if (Array.isArray(obj.data)) return obj.data as T[];
  }
  return [];
};

export const WebsiteAdminApi = {
  getContacts: () => websiteRequest<unknown>('/contacts').then((res) => toArray<WebsiteContact>(res, 'contacts')),
  getFaqs: () => websiteRequest<unknown>('/faqs').then((res) => toArray<WebsiteFaq>(res, 'faqs')),
  createFaq: (faq: Omit<WebsiteFaq, 'id'>) => websiteRequest<WebsiteFaq>('/faqs', {
    method: 'POST',
    body: JSON.stringify(faq),
  }),
  updateFaq: (faq: WebsiteFaq) => websiteRequest<WebsiteFaq>(`/faqs/${faq.id}`, {
    method: 'PUT',
    body: JSON.stringify(faq),
  }),
  deleteFaq: (id: string) => websiteRequest<{ success: boolean }>(`/faqs/${id}`, {
    method: 'DELETE',
  }),
  getSocialLinks: () => websiteRequest<WebsiteSocialLinks>('/social-links'),
  updateSocialLinks: (links: WebsiteSocialLinks) => websiteRequest<WebsiteSocialLinks>('/social-links', {
    method: 'PUT',
    body: JSON.stringify(links),
  }),
  getProfile: () => websiteRequest<WebsiteAdminProfile>('/admin/profile').catch(() => ({
    email: 'admin@activ.in',
    role: 'Website Admin',
  } as WebsiteAdminProfile)),
};
