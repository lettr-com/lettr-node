// ---------- Shared ----------

// Codes from the OpenAPI `ErrorCode` enum, plus two SDK-synthesized values
// ("unauthorized" for 401s, "unknown" as a fallback) the server doesn't emit.
export type ErrorCode =
  | "validation_error"
  | "invalid_domain"
  | "unconfigured_domain"
  | "send_error"
  | "retrieval_error"
  | "transmission_failed"
  | "resource_already_exists"
  | "not_found"
  | "template_not_found"
  | "insufficient_scope"
  | "schedule_cancellation_failed"
  | "quota_exceeded"
  | "daily_quota_exceeded"
  | "campaign_not_sendable"
  | "campaign_not_scheduled"
  | "idempotency_key_conflict"
  | "idempotency_in_progress"
  | "unauthorized"
  | "unknown";

/**
 * Always discriminate on `.type` first; treat `.error_code` as a sub-discriminator
 * INSIDE a type-narrowed block. Because `error_code` is present on both the
 * `validation` (optional) and `api` (required) variants, narrowing directly
 * with `if (error.error_code === "x")` widens to `validation | api` and loses
 * access to `error.errors`. Correct pattern:
 *
 * ```ts
 * if (error.type === "validation") {
 *   if (error.error_code === "campaign_not_sendable") { … }      // precondition
 *   else { showFieldErrors(error.errors); }                       // field validation
 * } else if (error.type === "api") {
 *   if (error.error_code === "unauthorized") { … }
 * }
 * ```
 */
export type LettrError =
  | {
      type: "validation";
      message: string;
      errors: Record<string, string[]>;
      /**
       * The API's `error_code`, when present. Populated for every 422 that
       * carries one — including precondition failures whose 422 schema has
       * no `errors` map (e.g. `campaign_not_sendable`, `campaign_not_scheduled`).
       * Lets callers discriminate beyond the human-readable `message` AFTER
       * narrowing on `type === "validation"`.
       */
      error_code?: ErrorCode;
    }
  | {
      type: "api";
      message: string;
      error_code: ErrorCode;
      /**
       * Seconds to wait before retrying, from the `Retry-After` header. Present
       * on `idempotency_in_progress` (retry with the SAME key) and on rate
       * limits. Absent on errors that must not be retried.
       */
      retry_after?: number;
    }
  | { type: "network"; message: string };

export type Result<T> =
  | { data: T; error: null }
  | { data: null; error: LettrError };

// ---------- Emails ----------

export interface Attachment {
  name: string;
  type: string;
  data: string;
}

export interface EmailOptions {
  click_tracking?: boolean;
  open_tracking?: boolean;
  transactional?: boolean;
  inline_css?: boolean;
  perform_substitutions?: boolean;
}

interface BaseEmailRequest {
  from: string;
  from_name?: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string | null;
  reply_to_name?: string | null;
  amp_html?: string | null;
  project_id?: number;
  template_version?: number;
  tag?: string;
  metadata?: Record<string, string>;
  headers?: Record<string, string>;
  substitution_data?: Record<string, string>;
  options?: EmailOptions;
  attachments?: Attachment[];
}

export type SendEmailRequest = BaseEmailRequest &
  (
    | { subject: string; html: string; text?: string | null }
    | { subject: string; html?: string | null; text: string }
    | { template_slug: string; subject?: string }
  );

export interface SendEmailResponse {
  request_id: string;
  accepted: number;
  rejected: number;
  message: string;
  /**
   * True when this response replayed an earlier send under the same
   * idempotency key — no second email went out. Still a success.
   */
  replayed: boolean;
}

export interface SendEmailOptions {
  /**
   * A key identifying one logical send. Reuse it when you retry and the API
   * returns the original result instead of delivering a second email.
   *
   * You choose the key; the SDK never generates one. It only works if both
   * attempts use the same value, and the SDK does not retry — one `send()` is
   * one HTTP request — so the retry is yours, and only you know that two calls
   * are the same logical send.
   *
   * 1–255 characters of `[A-Za-z0-9._-]`. Validated before the request.
   */
  idempotencyKey?: string;
}

export type ScheduleEmailRequest = SendEmailRequest & {
  /** ISO 8601, between 5 minutes and 30 days from now. */
  scheduled_at: string;
};

export type ScheduledEmailState =
  | "scheduled"
  | "sending"
  | "sent"
  | "cancelled"
  | "failed"
  /**
   * The states below are the sending provider's, not Lettr's. Reading back a
   * legacy provider transmission id is answered from delivery events, which
   * report the provider's vocabulary — so these arrive on that path only, and
   * never on a `sch_` id.
   */
  | "submitted"
  | "generating"
  | "delivered"
  | "bounced"
  | "unknown";

/**
 * The states a `sch_` scheduled email can be in — the five Lettr owns.
 *
 * This is what `listScheduled({ status })` filters on; the provider states in
 * {@link ScheduledEmailState} are not valid filter values and the API rejects
 * them with a 422.
 */
export type ScheduledEmailStatusFilter =
  | "scheduled"
  | "sending"
  | "sent"
  | "cancelled"
  | "failed";

/**
 * A scheduled email as Lettr holds it, from the moment it is accepted until
 * long after it went out.
 *
 * Two ids, and they are not interchangeable:
 *
 * - `request_id` (`sch_…`) is Lettr's own id and the only one that addresses
 *   the email — pass it to `getScheduled()` and `cancelScheduled()`. It exists
 *   the instant the email is accepted.
 * - `transmission_id` is the delivery provider's id. It is `null` until the
 *   email is actually handed to the provider, and it is the id carried by
 *   **webhook events**, so it is what you correlate incoming webhooks with.
 *
 * Reading a *pre-rework* SparkPost transmission id still works, and the API
 * answers it from delivery events in an older, thinner shape: no `request_id`
 * (the SDK fills it in from `transmission_id`, so the field is always
 * populated) and no `accepted`, `rejected`, `tag` or `failure_reason` — those
 * four are typed as always present because every email scheduled since the
 * rework carries them.
 */
export interface ScheduledEmail {
  /** Lettr's own id, `sch_…`. The id that addresses this email. */
  request_id: string;
  /** The provider's id, and the one webhook events carry. `null` until sent. */
  transmission_id: string | null;
  state: ScheduledEmailState;
  scheduled_at: string | null;
  from: string;
  from_name: string | null;
  subject: string | null;
  recipients: string[];
  num_recipients: number;
  /** Recipients the API took responsibility for. Drops to 0 once cancelled. */
  accepted: number;
  rejected: number;
  tag: string | null;
  /** Why the send failed. Populated when `state` is `"failed"`. */
  failure_reason: string | null;
  events: EmailEvent[];
}

/** @deprecated Renamed to `ScheduledEmail`. */
export type ScheduledTransmission = ScheduledEmail;

/**
 * @deprecated `cancelScheduled()` now resolves to the cancelled
 * `ScheduledEmail` rather than a bare message.
 */
export interface CancelScheduledResponse {
  message: string;
}

export interface ScheduledEmailPagination {
  total: number;
  per_page: number;
  current_page: number;
  last_page: number;
}

export interface ListScheduledEmailsParams {
  status?: ScheduledEmailStatusFilter;
  /** 1–100. Defaults to 25. */
  per_page?: number;
  /** 1-based. */
  page?: number;
}

export interface ListScheduledEmailsResponse {
  scheduled_emails: ScheduledEmail[];
  pagination: ScheduledEmailPagination;
}

// ---------- Sent Emails (GET /emails) ----------

export interface SentEmail {
  event_id: string;
  type: string;
  timestamp: string;
  request_id: string | null;
  message_id: string | null;
  subject: string | null;
  friendly_from: string | null;
  sending_domain: string | null;
  rcpt_to: string | null;
  raw_rcpt_to: string | null;
  recipient_domain: string | null;
  mailbox_provider: string | null;
  mailbox_provider_region: string | null;
  sending_ip: string | null;
  click_tracking: boolean | null;
  open_tracking: boolean | null;
  transactional: boolean | null;
  msg_size: number | null;
  injection_time: string | null;
  rcpt_meta: Record<string, unknown> | null;
}

export interface ListSentEmailsParams {
  per_page?: number;
  cursor?: string;
  recipients?: string;
  from?: string;
  to?: string;
}

export interface ListSentEmailsResponse {
  events: {
    data: SentEmail[];
    total_count: number;
    from: string;
    to: string;
    pagination: {
      next_cursor: string | null;
      per_page: number;
    };
  };
}

// ---------- Email Events (GET /emails/events) ----------

export interface UserAgentParsed {
  agent_family: string | null;
  device_brand: string | null;
  device_family: string | null;
  os_family: string | null;
  os_version: string | null;
  is_mobile: boolean | null;
  is_proxy: boolean | null;
  is_prefetched: boolean | null;
}

export interface GeoIp {
  country: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  zip: string | null;
  postal_code: string | null;
}

export interface BaseEmailEvent {
  event_id: string;
  type: string;
  timestamp: string;
  request_id: string | null;
  message_id: string | null;
  subject: string | null;
  friendly_from: string | null;
  sending_domain: string | null;
  rcpt_to: string | null;
  raw_rcpt_to: string | null;
  recipient_domain: string | null;
  mailbox_provider: string | null;
  mailbox_provider_region: string | null;
  sending_ip: string | null;
  click_tracking: boolean | null;
  open_tracking: boolean | null;
  transactional: boolean | null;
  msg_size: number | null;
  injection_time: string | null;
  rcpt_meta: unknown[] | null;
  campaign_id: string | null;
  template_id: string | null;
  template_version: string | null;
  ip_pool: string | null;
  msg_from: string | null;
  rcpt_type: string | null;
  rcpt_tags: string[] | null;
  amp_enabled: boolean | null;
  delv_method: string | null;
  recv_method: string | null;
  routing_domain: string | null;
  scheduled_time: string | null;
  ab_test_id: string | null;
  ab_test_version: string | null;
}

export interface InjectionEvent extends BaseEmailEvent {
  type: "injection";
  initial_pixel: boolean | null;
}

export interface DeliveryEvent extends BaseEmailEvent {
  type: "delivery";
  queue_time: number | null;
  outbound_tls: string | null;
}

export interface BounceEvent extends BaseEmailEvent {
  type: "bounce";
  bounce_class: number | null;
  error_code: string | null;
  reason: string | null;
  raw_reason: string | null;
  num_retries: number | null;
  device_token: string | null;
}

export interface DelayEvent extends BaseEmailEvent {
  type: "delay";
  reason: string | null;
  raw_reason: string | null;
  error_code: string | null;
  bounce_class: number | null;
  num_retries: number | null;
  queue_time: number | null;
  outbound_tls: string | null;
}

export interface OutOfBandEvent extends BaseEmailEvent {
  type: "out_of_band";
  bounce_class: number | null;
  error_code: string | null;
  reason: string | null;
  raw_reason: string | null;
  device_token: string | null;
}

export interface SpamComplaintEvent extends BaseEmailEvent {
  type: "spam_complaint";
  fbtype: string | null;
  report_by: string | null;
  report_to: string | null;
}

export interface PolicyRejectionEvent extends BaseEmailEvent {
  type: "policy_rejection";
  remote_addr: string | null;
  reason: string | null;
  raw_reason: string | null;
  error_code: string | null;
  bounce_class: number | null;
}

export interface ClickEvent extends BaseEmailEvent {
  type: "click";
  target_link_url: string | null;
  target_link_name: string | null;
  user_agent: string | null;
  user_agent_parsed: UserAgentParsed | null;
  geo_ip: GeoIp | null;
  ip_address: string | null;
}

export interface OpenEvent extends BaseEmailEvent {
  type: "open";
  user_agent: string | null;
  user_agent_parsed: UserAgentParsed | null;
  geo_ip: GeoIp | null;
  ip_address: string | null;
  initial_pixel: boolean | null;
}

export interface InitialOpenEvent extends BaseEmailEvent {
  type: "initial_open";
  user_agent: string | null;
  user_agent_parsed: UserAgentParsed | null;
  geo_ip: GeoIp | null;
  ip_address: string | null;
  initial_pixel: boolean | null;
}

export interface AmpClickEvent extends BaseEmailEvent {
  type: "amp_click";
  target_link_url: string | null;
  target_link_name: string | null;
  user_agent: string | null;
  user_agent_parsed: UserAgentParsed | null;
  geo_ip: GeoIp | null;
  ip_address: string | null;
}

export interface AmpOpenEvent extends BaseEmailEvent {
  type: "amp_open";
  user_agent: string | null;
  user_agent_parsed: UserAgentParsed | null;
  geo_ip: GeoIp | null;
  ip_address: string | null;
  initial_pixel: boolean | null;
}

export interface AmpInitialOpenEvent extends BaseEmailEvent {
  type: "amp_initial_open";
  user_agent: string | null;
  user_agent_parsed: UserAgentParsed | null;
  geo_ip: GeoIp | null;
  ip_address: string | null;
  initial_pixel: boolean | null;
}

export interface GenerationFailureEvent extends BaseEmailEvent {
  type: "generation_failure";
  reason: string | null;
  raw_reason: string | null;
  error_code: string | null;
}

export interface GenerationRejectionEvent extends BaseEmailEvent {
  type: "generation_rejection";
  reason: string | null;
  raw_reason: string | null;
  error_code: string | null;
}

export interface ListUnsubscribeEvent extends BaseEmailEvent {
  type: "list_unsubscribe";
}

export interface LinkUnsubscribeEvent extends BaseEmailEvent {
  type: "link_unsubscribe";
}

export type EmailEvent =
  | InjectionEvent
  | DeliveryEvent
  | BounceEvent
  | DelayEvent
  | OutOfBandEvent
  | SpamComplaintEvent
  | PolicyRejectionEvent
  | ClickEvent
  | OpenEvent
  | InitialOpenEvent
  | AmpClickEvent
  | AmpOpenEvent
  | AmpInitialOpenEvent
  | GenerationFailureEvent
  | GenerationRejectionEvent
  | ListUnsubscribeEvent
  | LinkUnsubscribeEvent;

export interface ListEmailsParams {
  per_page?: number;
  cursor?: string;
  recipients?: string;
  from?: string;
  to?: string;
  events?: string;
  transmissions?: string;
  bounce_classes?: string;
}

export interface ListEmailsResponse {
  events: {
    data: EmailEvent[];
    total_count: number;
    from: string;
    to: string;
    pagination: {
      next_cursor: string | null;
      per_page: number;
    };
  };
}

export interface GetEmailParams {
  from?: string;
  to?: string;
}

export interface GetEmailResponse {
  transmission_id: string;
  state: string;
  scheduled_at: string | null;
  from: string;
  from_name: string | null;
  subject: string;
  recipients: string[];
  num_recipients: number;
  events: EmailEvent[];
}

// ---------- Domains ----------

export interface Domain {
  domain: string;
  status: "pending" | "approved" | "blocked";
  status_label: string;
  can_send: boolean;
  cname_status: string | null;
  dkim_status: string | null;
  created_at: string;
  updated_at: string;
}

export interface DnsProvider {
  provider: string;
  provider_label: string;
  nameservers: string[];
  error: string | null;
}

export interface DomainDetail extends Domain {
  dmarc_status: string | null;
  spf_status: string | null;
  is_primary_domain: boolean;
  tracking_domain: string | null;
  dns: {
    dkim: {
      selector: string;
      public: string;
      headers?: string;
    } | null;
  };
  dns_provider: DnsProvider | null;
}

export interface ListDomainsResponse {
  domains: Domain[];
}

export interface CreateDomainResponse {
  domain: string;
  status: string;
  status_label: string;
  dkim: {
    public: string;
    selector: string;
    headers: string;
    signing_domain?: string;
  };
}

export interface DmarcValidationResult {
  is_valid: boolean;
  status: string;
  found_at_domain: string | null;
  record: string | null;
  policy: string | null;
  subdomain_policy: string | null;
  error: string | null;
  covered_by_parent_policy: boolean;
}

export interface SpfValidationResult {
  is_valid: boolean;
  status: string;
  record: string | null;
  error: string | null;
  includes_sparkpost: boolean;
}

export interface VerifyDomainResponse {
  domain: string;
  dkim_status: string;
  cname_status: string;
  dmarc_status: string;
  spf_status: string;
  is_primary_domain: boolean;
  ownership_verified: string | null;
  dns?: {
    dkim_record: string | null;
    cname_record: string | null;
    dkim_error: string | null;
    cname_error: string | null;
    dmarc_record: string | null;
    dmarc_error: string | null;
    spf_record: string | null;
    spf_error: string | null;
  };
  dmarc?: DmarcValidationResult;
  spf?: SpfValidationResult;
}

// ---------- Templates ----------

/**
 * Which module a template belongs to.
 *
 * The two do not mix: only `"campaign"` templates can be picked by the campaign
 * builder, and only `"transactional"` ones can be sent as single emails. A
 * template is filed into a folder of its own module.
 */
export type TemplatePurpose = "transactional" | "campaign";

/**
 * How far a template has got through preparation.
 *
 * Creating or updating a template through the API defers image migration and
 * HTML rendering to a background job. On a create with JSON there is no HTML at
 * all until it finishes; on an **update** the previous render stays in place, so
 * the template is still sendable but is serving the *old* content.
 *
 * So `"ready"` answers "is what I sent what will go out", which is not the same
 * question as "can I send this".
 */
export type TemplatePreparationStatus = "pending" | "ready" | "failed";

export interface Template {
  id: number;
  name: string;
  slug: string;
  project_id: number;
  folder_id: number;
  purpose: TemplatePurpose;
  preparation_status: TemplatePreparationStatus;
  created_at: string;
  updated_at: string;
}

export interface TemplateDetail extends Template {
  active_version: number;
  versions_count: number;
  html: string | null;
  json: string | null;
}

export interface CreateTemplateRequest {
  name: string;
  html?: string;
  json?: string;
  project_id?: number;
  /** Must belong to the same module as `purpose`. Discover one with `client.folders.list()`. */
  folder_id?: number;
  /** Omit to let the API decide, which today means `"transactional"`. */
  purpose?: TemplatePurpose;
}

/**
 * Note the absence of `purpose`: `PUT /templates/{slug}` does not accept one, so
 * a template cannot change module in place. Set it on create.
 */
export interface UpdateTemplateRequest {
  name?: string;
  html?: string;
  json?: string;
  project_id?: number;
}

export interface ListTemplatesParams {
  project_id?: number;
  /**
   * Narrow the list to one folder of the resolved project. Discover ids with
   * `client.folders.list()`.
   *
   * A folder that is not in that project answers **404**, not an empty list —
   * so a typo cannot be misread as "nothing is there yet".
   */
  folder_id?: number;
  /** Narrow the list to one module. Omit for both. */
  purpose?: TemplatePurpose;
  per_page?: number;
  page?: number;
}

export interface MergeTag {
  key: string;
  required?: boolean;
  type?: string;
  children?: MergeTag[];
}

export interface ListTemplatesResponse {
  templates: Template[];
  pagination: {
    total: number;
    per_page: number;
    current_page: number;
    last_page: number;
  };
}

export interface CreateTemplateResponse {
  id: number;
  name: string;
  slug: string;
  project_id: number;
  folder_id: number;
  purpose: TemplatePurpose;
  preparation_status: TemplatePreparationStatus;
  active_version: number;
  merge_tags: MergeTag[];
  created_at: string;
}

export interface UpdateTemplateResponse {
  id: number;
  name: string;
  slug: string;
  project_id: number;
  folder_id: number;
  purpose: TemplatePurpose;
  preparation_status: TemplatePreparationStatus;
  active_version: number;
  merge_tags: MergeTag[];
  created_at: string;
  updated_at: string;
}

export interface GetMergeTagsResponse {
  project_id: number;
  template_slug: string;
  version: number;
  merge_tags: MergeTag[];
}

export interface GetMergeTagsParams {
  project_id?: number;
  version?: number;
}

export interface GetTemplateHtmlParams {
  project_id: number;
  slug: string;
}

export interface GetTemplateHtmlResponse {
  html: string;
  merge_tags: { key: string; name: string; required: boolean }[];
  subject: string | null;
}

// ---------- Webhooks ----------

export type WebhookEvent =
  | "message.injection"
  | "message.delivery"
  | "message.bounce"
  | "message.delay"
  | "message.out_of_band"
  | "message.spam_complaint"
  | "message.policy_rejection"
  | "engagement.click"
  | "engagement.open"
  | "engagement.initial_open"
  | "engagement.amp_click"
  | "engagement.amp_open"
  | "engagement.amp_initial_open"
  | "generation.generation_failure"
  | "generation.generation_rejection"
  | "unsubscribe.list_unsubscribe"
  | "unsubscribe.link_unsubscribe"
  | "relay.relay_injection"
  | "relay.relay_rejection"
  | "relay.relay_delivery"
  | "relay.relay_tempfail"
  | "relay.relay_permfail";

export interface Webhook {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  event_types: WebhookEvent[] | null;
  auth_type: string;
  has_auth_credentials: boolean;
  last_successful_at: string | null;
  last_failure_at: string | null;
  last_status: string | null;
}

export interface ListWebhooksResponse {
  webhooks: Webhook[];
}

export interface CreateWebhookRequest {
  name: string;
  url: string;
  auth_type: "none" | "basic" | "oauth2";
  auth_username?: string;
  auth_password?: string;
  oauth_client_id?: string;
  oauth_client_secret?: string;
  oauth_token_url?: string;
  events_mode: "all" | "selected";
  events?: WebhookEvent[];
}

export interface UpdateWebhookRequest {
  name?: string;
  url?: string;
  /** @deprecated Use `url` instead. Passing `target` still works; it will be sent as `url` to the API. */
  target?: string;
  auth_type?: "none" | "basic" | "oauth2";
  auth_username?: string;
  auth_password?: string;
  oauth_token_url?: string;
  oauth_client_id?: string;
  oauth_client_secret?: string;
  events?: WebhookEvent[];
  active?: boolean;
}

// ---------- Projects ----------

export interface Project {
  id: number;
  name: string;
  emoji: string | null;
  team_id: number;
  created_at: string;
  updated_at: string;
}

export interface ListProjectsParams {
  per_page?: number;
  page?: number;
}

export interface ListProjectsResponse {
  projects: Project[];
  pagination: {
    total: number;
    per_page: number;
    current_page: number;
    last_page: number;
  };
}

// ---------- Folders ----------

/**
 * A folder templates are filed into.
 *
 * `id` is what `CreateTemplateRequest["folder_id"]` expects, so listing folders
 * is how a caller picks where a template lands without hardcoding an integer
 * read out of an app URL.
 */
export interface Folder {
  id: number;
  name: string;
  project_id: number;
  purpose: TemplatePurpose;
  templates_count: number;
  created_at: string;
  updated_at: string;
}

export interface ListFoldersParams {
  /** Omit to use the team's default project, as `templates.list()` does. */
  project_id?: number;
  /** Narrow the list to one module. Omit for both. */
  purpose?: TemplatePurpose;
  per_page?: number;
  page?: number;
}

export interface ListFoldersResponse {
  folders: Folder[];
  pagination: {
    total: number;
    per_page: number;
    current_page: number;
    last_page: number;
  };
}

// ---------- Audience ----------

export interface AudiencePagination {
  total: number;
  per_page: number;
  current_page: number;
  last_page: number;
}

export type AudienceContactStatus =
  | "subscribed"
  | "unsubscribed"
  | "bounced"
  | "complained"
  | "unverified";

// Audience: Lists

export interface AudienceList {
  id: string;
  name: string;
  contacts_count: number;
}

export interface ListAudienceListsParams {
  page?: number;
  per_page?: number;
}

export interface ListAudienceListsData {
  lists: AudienceList[];
  pagination: AudiencePagination;
}

export interface CreateAudienceListRequest {
  name: string;
}

export interface UpdateAudienceListRequest {
  name?: string;
}

export interface BulkDeleteAudienceListsRequest {
  list_ids: string[];
}

export interface BulkDeleteAudienceListsData {
  deleted: number;
}

// Audience: Contacts

export interface AudienceContactListLink {
  id: string;
  name: string;
}

export interface AudienceContactTopicLink {
  id: string;
  name: string;
}

export interface AudienceContact {
  id: string;
  email: string;
  status: AudienceContactStatus;
  properties: Record<string, string>;
  created_at: string;
  lists: AudienceContactListLink[];
  topics: AudienceContactTopicLink[];
}

export interface ListAudienceContactsParams {
  page?: number;
  per_page?: number;
  search?: string;
  status?: AudienceContactStatus;
  list_id?: string;
  segment_id?: string;
}

export interface ListAudienceContactsData {
  contacts: AudienceContact[];
  pagination: AudiencePagination;
}

export interface DoubleOptInConfig {
  from: string;
  from_name?: string | null;
  subject: string;
  template_slug: string;
  redirect_url: string;
}

export interface CreateAudienceContactRequest {
  email: string;
  list_id?: string | null;
  properties?: Record<string, string> | null;
  double_opt_in?: DoubleOptInConfig;
}

export interface UpdateAudienceContactRequest {
  email?: string;
  status?: "subscribed" | "unsubscribed";
  properties?: Record<string, string | null>;
}

/**
 * What a write request should DO with a topic.
 *
 * Distinct from {@link AudienceTopicDefaultSubscription}, which describes how a
 * topic behaves for contacts that say nothing. `"opt_out"` here also cancels
 * the auto-subscription a topic with `default_subscription: "opt_out"` would
 * otherwise give a newly created contact, so both can be expressed in one
 * request instead of a create followed by an unsubscribe.
 */
export type AudienceTopicSubscriptionState = "opt_in" | "opt_out";

export interface AudienceTopicSubscription {
  id: string;
  /** Defaults to `"opt_in"` server-side when omitted. */
  subscription?: AudienceTopicSubscriptionState;
}

/**
 * One contact in a bulk create payload.
 *
 * `list_ids` and `topics` here are applied **on top of** the batch-wide ones on
 * {@link BulkCreateAudienceContactsRequest}; a `properties` key here overrides
 * the batch-wide value for the same key, and a row-level `"opt_out"` beats a
 * batch-level `"opt_in"`.
 *
 * A row that fails validation is skipped rather than failing the request — it
 * comes back in {@link BulkCreateAudienceContactsData.errors}.
 */
export interface BulkAudienceContactRow {
  email: string;
  /** Each key must match a property defined for the team. */
  properties?: Record<string, string> | null;
  list_ids?: string[] | null;
  topics?: AudienceTopicSubscription[] | null;
}

interface BulkCreateAudienceContactsOptions {
  /** Folded into `list_ids` server-side. Kept for backward compatibility. */
  list_id?: string | null;
  /** Applied to every contact in the batch; a row's own key wins. */
  properties?: Record<string, string> | null;
  /** Max 50. Batch-wide lists, unioned into every row. */
  list_ids?: string[] | null;
  /** Max 50. Batch-wide topic subscriptions. */
  topics?: AudienceTopicSubscription[] | null;
  /**
   * Defaults to `false`. When `false`, existing contacts keep their properties
   * but are still attached to the requested lists. When `true`, submitted
   * property keys overwrite (absent keys are preserved) and `"opt_out"` can
   * drop an existing subscription.
   */
  update_existing?: boolean;
}

/**
 * Two shapes, exactly one of which must be filled in:
 *
 * - `emails` — a flat list of addresses that all share the batch-wide lists,
 *   properties and topics. The original shape, unchanged.
 * - `contacts` — one {@link BulkAudienceContactRow} per contact, each with its
 *   own properties, lists and topic subscriptions.
 *
 * Up to 1000 entries either way.
 */
export type BulkCreateAudienceContactsRequest =
  | (BulkCreateAudienceContactsOptions & {
      emails: string[];
      contacts?: never;
    })
  | (BulkCreateAudienceContactsOptions & {
      contacts: BulkAudienceContactRow[];
      emails?: never;
    });

/** Reason a single row was skipped during a bulk create. */
export type BulkAudienceContactErrorCode =
  | "missing_email"
  | "invalid_email"
  | "invalid_property_value"
  | "unknown_property_key"
  | "unknown_list"
  | "unknown_topic"
  | "invalid_topic_subscription";

export interface BulkAudienceContactError {
  /** Zero-based position of the row in the submitted array. */
  index: number;
  email: string | null;
  /**
   * `(string & {})` keeps autocomplete for the known codes while letting a code
   * added server-side through as a plain string instead of failing to type.
   */
  error_code: BulkAudienceContactErrorCode | (string & {});
  error: string;
}

/**
 * Identity of a contact that exists after a bulk create, so the caller can
 * chain straight into the bulk list and topic endpoints without looking ids up.
 */
export interface BulkAudienceContactRef {
  id: string;
  email: string;
  /** `true` when this request created the contact, `false` when it already existed. */
  created: boolean;
}

/**
 * A bulk create can partially succeed: rows that fail validation are skipped
 * and reported in `errors` while the rest of the batch is written, and the call
 * still returns HTTP 201. **Do not read a successful `result.error === null` as
 * "everything landed"** — check `errors.length`.
 *
 * `already_existed` and `updated` overlap by design. They answer different
 * questions ("was the address already in the audience?" vs "did this request
 * change the contact?"), so they do not sum to the row count: a contact that
 * already existed and got attached to a list is counted in both.
 */
export interface BulkCreateAudienceContactsData {
  created: number;
  already_existed: number;
  /**
   * Existing contacts this request changed — properties merged, a list or topic
   * attached, or a subscription dropped.
   */
  updated: number;
  /** Number of skipped rows. Always equal to `errors.length`. */
  error_count: number;
  errors: BulkAudienceContactError[];
  /** Every contact that exists after the request, in submission order. */
  contacts: BulkAudienceContactRef[];
}

/**
 * Body for the bulk topic subscribe/unsubscribe endpoints. Both directions
 * process every `contact_ids × topic_ids` combination.
 */
export interface BulkAudienceContactTopicsRequest {
  /** 1–1000 contact ids. */
  contact_ids: string[];
  /** 1–50 topic ids. */
  topic_ids: string[];
}

export interface BulkSubscribeContactsTopicsData {
  subscribed: number;
  already_subscribed: number;
  total_pairs: number;
}

export interface BulkUnsubscribeContactsTopicsData {
  unsubscribed: number;
  total_pairs: number;
}

export interface BulkAudienceContactListsRequest {
  contact_ids: string[];
  list_ids: string[];
}

export interface BulkAttachContactsListsData {
  attached: number;
  already_attached: number;
  total_pairs: number;
}

export interface BulkDetachContactsListsData {
  detached: number;
  not_present: number;
  total_pairs: number;
}

// Audience: Topics

export type AudienceTopicVisibility = "private" | "public";

export type AudienceTopicDefaultSubscription = "opt_in" | "opt_out";

export interface AudienceTopic {
  id: string;
  name: string;
  description: string | null;
  default_subscription: AudienceTopicDefaultSubscription;
  visibility: AudienceTopicVisibility;
  contacts_count: number;
  created_at: string | null;
}

export interface ListAudienceTopicsParams {
  page?: number;
  per_page?: number;
}

export interface ListAudienceTopicsData {
  topics: AudienceTopic[];
  pagination: AudiencePagination;
}

export interface CreateAudienceTopicRequest {
  name: string;
  description?: string | null;
  default_subscription?: AudienceTopicDefaultSubscription;
  visibility?: AudienceTopicVisibility;
}

export interface UpdateAudienceTopicRequest {
  name?: string;
  description?: string | null;
  visibility?: AudienceTopicVisibility;
}

// Audience: Properties

export type AudiencePropertyType =
  | "string"
  | "number"
  | "boolean"
  | "date"
  | "json";

export interface AudienceProperty {
  id: string;
  name: string;
  type: AudiencePropertyType;
  fallback_value: string | null;
  created_at: string;
}

export interface ListAudiencePropertiesParams {
  page?: number;
  per_page?: number;
}

export interface ListAudiencePropertiesData {
  properties: AudienceProperty[];
  pagination: AudiencePagination;
}

export interface CreateAudiencePropertyRequest {
  name: string;
  type: AudiencePropertyType;
  fallback_value?: string | null;
}

export interface UpdateAudiencePropertyRequest {
  fallback_value?: string | null;
}

// Audience: Segments

export type SegmentOperator =
  | "contains"
  | "not_contains"
  | "equals"
  | "not_equals"
  | "starts_with"
  | "not_starts_with"
  | "ends_with"
  | "not_ends_with"
  | "is_true"
  | "is_false"
  | "greater_than"
  | "greater_than_or_equal"
  | "less_than"
  | "less_than_or_equal"
  | "before"
  | "after";

export interface SegmentCondition {
  field: string;
  operator: SegmentOperator;
  value?: string | null;
}

export interface SegmentConditionGroup {
  conditions: SegmentCondition[];
}

export interface SegmentConditionsInput {
  groups: SegmentConditionGroup[];
}

export interface AudienceSegment {
  id: string;
  name: string;
  list_id: string | null;
  list_name: string | null;
  condition_groups: SegmentConditionGroup[];
  cached_contacts_count: number | null;
  created_at: string;
}

export interface ListAudienceSegmentsParams {
  page?: number;
  per_page?: number;
  list_id?: string;
}

export interface ListAudienceSegmentsData {
  segments: AudienceSegment[];
  pagination: AudiencePagination;
}

export interface CreateAudienceSegmentRequest {
  name: string;
  list_id?: string | null;
  conditions: SegmentConditionsInput;
}

export interface UpdateAudienceSegmentRequest {
  name?: string;
  list_id?: string | null;
  conditions?: SegmentConditionsInput;
}

// ---------- Campaigns ----------

export type CampaignStatus =
  | "draft"
  | "scheduled"
  | "preparing"
  | "in_review"
  | "sending"
  | "sent"
  | "failed";

export type CampaignEventType =
  | "injection"
  | "delivery"
  | "bounce"
  | "spam_complaint"
  | "open"
  | "click"
  | "list_unsubscribe";

export interface CampaignStats {
  injections: number;
  deliveries: number;
  bounces: number;
  spam_complaints: number;
  opens: number;
  unique_opens: number;
  clicks: number;
  unique_clicks: number;
  unsubscribes: number;
}

export interface CampaignPagination {
  total: number;
  per_page: number;
  current_page: number;
  last_page: number;
}

export interface CampaignSummary {
  id: string;
  name: string;
  subject: string | null;
  from_email: string | null;
  from_name: string | null;
  reply_to: string | null;
  status: CampaignStatus;
  scheduled_at: string | null;
  total_recipients: number | null;
  sent_count: number;
  sent_at: string | null;
  created_at: string;
  stats: CampaignStats;
}

export interface CampaignDetail extends CampaignSummary {
  html_content: string | null;
}

export interface ListCampaignsParams {
  page?: number;
  per_page?: number;
  status?: CampaignStatus;
}

export interface ListCampaignsData {
  campaigns: CampaignSummary[];
  pagination: CampaignPagination;
}

export interface CampaignEvent {
  event_id: string;
  event_type: CampaignEventType;
  email: string;
  timestamp: string;
  bounce_class: string | null;
  reason: string | null;
  target_link_url: string | null;
  user_agent: string | null;
}

export interface ListCampaignEventsParams {
  event_type?: CampaignEventType;
  email?: string;
  start_date?: string;
  end_date?: string;
  limit?: number;
  cursor?: string;
}

export interface ListCampaignEventsData {
  events: CampaignEvent[];
  next_cursor: string | null;
}

export interface ScheduleCampaignRequest {
  scheduled_at: string;
}

export interface CampaignActionResponse {
  message: string;
  data?: CampaignSummary;
}

// ---------- System ----------

export interface HealthResponse {
  status: string;
  timestamp: string;
}

/**
 * The data region of a team's account.
 *
 * It says where the team's mail is sent and received; DNS records, the Sandbox
 * domain and inbound mail servers follow it.
 */
export type DataRegion = "eu" | "us";

export interface AuthCheckResponse {
  team_id: number;
  region?: DataRegion;
  timestamp: string;
}
