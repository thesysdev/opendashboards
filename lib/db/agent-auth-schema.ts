import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/*
 * Better Auth's tables, for agents that sign in over MCP (lib/agent-auth).
 * Their columns are the library's: after upgrading it, compare them with
 * `getAuthTables` (tests/agent-auth-schema.test.ts does). People don't sign in
 * here: a "user" is only our own user's id, and a "session" lives for as long
 * as one approval. The agents someone let in are the rows of
 * `agent_auth_oauth_consent`.
 */

export const agentAuthUser = pgTable(
  "agent_auth_user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
);

export const agentAuthSession = pgTable(
  "agent_auth_session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id").notNull().references(() => agentAuthUser.id, { onDelete: "cascade" }),
  },
  (table) => [index("agent_auth_session_user_id_idx").on(table.userId)],
);

export const agentAuthAccount = pgTable(
  "agent_auth_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id").notNull().references(() => agentAuthUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("agent_auth_account_user_id_idx").on(table.userId)],
);

export const agentAuthVerification = pgTable(
  "agent_auth_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("agent_auth_verification_identifier_idx").on(table.identifier)],
);

export const agentAuthJwks = pgTable(
  "agent_auth_jwks",
  {
    id: text("id").primaryKey(),
    publicKey: text("public_key").notNull(),
    privateKey: text("private_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    alg: text("alg"),
    crv: text("crv"),
  },
);

export const agentAuthOauthClient = pgTable(
  "agent_auth_oauth_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes").array(),
    userId: text("user_id").references(() => agentAuthUser.id),
    createdAt: timestamp("created_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean("backchannel_logout_session_required"),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
  },
  (table) => [index("agent_auth_oauth_client_user_id_idx").on(table.userId)],
);

export const agentAuthOauthResource = pgTable(
  "agent_auth_oauth_resource",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull().unique(),
    name: text("name").notNull(),
    accessTokenTtl: integer("access_token_ttl"),
    refreshTokenTtl: integer("refresh_token_ttl"),
    signingAlgorithm: text("signing_algorithm"),
    signingKeyId: text("signing_key_id"),
    allowedScopes: text("allowed_scopes").array(),
    customClaims: jsonb("custom_claims"),
    dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required").default(false),
    disabled: boolean("disabled").default(false),
    createdAt: timestamp("created_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    policyVersion: integer("policy_version"),
    metadata: jsonb("metadata"),
  },
);

export const agentAuthOauthClientResource = pgTable(
  "agent_auth_oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().references(() => agentAuthOauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id").notNull().references(() => agentAuthOauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }),
  },
  (table) => [index("agent_auth_oauth_client_resource_client_id_idx").on(table.clientId), index("agent_auth_oauth_client_resource_resource_id_idx").on(table.resourceId)],
);

export const agentAuthOauthRefreshToken = pgTable(
  "agent_auth_oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull().references(() => agentAuthOauthClient.clientId),
    sessionId: text("session_id").references(() => agentAuthSession.id, { onDelete: "set null" }),
    userId: text("user_id").notNull().references(() => agentAuthUser.id),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    revoked: timestamp("revoked", { withTimezone: true }),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at", { withTimezone: true }),
    authTime: timestamp("auth_time", { withTimezone: true }),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [index("agent_auth_oauth_refresh_token_client_id_idx").on(table.clientId), index("agent_auth_oauth_refresh_token_session_id_idx").on(table.sessionId), index("agent_auth_oauth_refresh_token_user_id_idx").on(table.userId), index("agent_auth_oauth_refresh_token_authorization_code_id_idx").on(table.authorizationCodeId)],
);

export const agentAuthOauthAccessToken = pgTable(
  "agent_auth_oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id").notNull().references(() => agentAuthOauthClient.clientId),
    sessionId: text("session_id").references(() => agentAuthSession.id, { onDelete: "set null" }),
    userId: text("user_id").references(() => agentAuthUser.id),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => agentAuthOauthRefreshToken.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    revoked: timestamp("revoked", { withTimezone: true }),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [index("agent_auth_oauth_access_token_client_id_idx").on(table.clientId), index("agent_auth_oauth_access_token_session_id_idx").on(table.sessionId), index("agent_auth_oauth_access_token_user_id_idx").on(table.userId), index("agent_auth_oauth_access_token_authorization_code_id_idx").on(table.authorizationCodeId), index("agent_auth_oauth_access_token_refresh_id_idx").on(table.refreshId)],
);

export const agentAuthOauthConsent = pgTable(
  "agent_auth_oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().references(() => agentAuthOauthClient.clientId),
    userId: text("user_id").references(() => agentAuthUser.id),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("agent_auth_oauth_consent_client_id_idx").on(table.clientId), index("agent_auth_oauth_consent_user_id_idx").on(table.userId)],
);

export const agentAuthOauthClientAssertion = pgTable(
  "agent_auth_oauth_client_assertion",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
);

export const agentAuthRateLimit = pgTable(
  "agent_auth_rate_limit",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull().unique(),
    count: integer("count").notNull(),
    lastRequest: bigint("last_request", { mode: "number" }).notNull(),
  },
);

/** By the names Better Auth knows them by. */
export const agentAuthTables = {
  user: agentAuthUser,
  session: agentAuthSession,
  account: agentAuthAccount,
  verification: agentAuthVerification,
  jwks: agentAuthJwks,
  oauthClient: agentAuthOauthClient,
  oauthResource: agentAuthOauthResource,
  oauthClientResource: agentAuthOauthClientResource,
  oauthRefreshToken: agentAuthOauthRefreshToken,
  oauthAccessToken: agentAuthOauthAccessToken,
  oauthConsent: agentAuthOauthConsent,
  oauthClientAssertion: agentAuthOauthClientAssertion,
  rateLimit: agentAuthRateLimit,
};
