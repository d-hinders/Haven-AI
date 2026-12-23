import type { PoolClient } from 'pg'
import * as initial from './000_initial.js'
import * as selfSignAgents from './001_self_sign_agents.js'
import * as selfSignPaymentIntents from './002_self_sign_payment_intents.js'
import * as x402Resources from './003_x402_resources.js'
import * as simplifyPolicy from './004_simplify_policy.js'
import * as dashboardOverview from './005_dashboard_overview.js'
import * as userPasskeys from './006_user_passkeys.js'
import * as accountDefaultName from './007_account_default_name.js'
import * as userName from './008_user_name.js'
import * as ownerAliases from './009_owner_aliases.js'
import * as x402StandardMetadata from './010_x402_standard_metadata.js'
import * as approvalRequestSource from './011_approval_request_source.js'
import * as machinePaymentMetadata from './012_machine_payment_metadata.js'
import * as machinePaymentReconciliationEvents from './013_machine_payment_reconciliation_events.js'
import * as machinePaymentEvidence from './014_machine_payment_evidence.js'
import * as agentToolInvocations from './015_agent_tool_invocations.js'
import * as agentLastSeen from './016_agent_last_seen.js'
import * as agentConnectionSetups from './017_agent_connection_setups.js'
import * as machinePaymentApprovalEvidenceRefs from './018_machine_payment_approval_evidence_refs.js'
import * as merchantCatalog from './019_merchant_catalog.js'
import * as sendIdempotencyKey from './020_send_idempotency_key.js'
import * as onboardingEvents from './021_onboarding_events.js'
import * as delegateSweeps from './022_delegate_sweeps.js'
import * as delegateSweepTxHashIndex from './023_delegate_sweep_tx_hash_index.js'
import * as safeApproverMetadata from './024_safe_approver_metadata.js'
import * as catalogConsecutiveFailures from './025_catalog_consecutive_failures.js'
import * as machinePaymentBookTimeFx from './026_machine_payment_book_time_fx.js'
import * as fortnoxConnections from './027_fortnox_connections.js'
import * as merchantAccountOverrides from './028_merchant_account_overrides.js'
import * as paymentFees from './029_payment_fees.js'
import * as merchantCatalogCountry from './030_merchant_catalog_country.js'
import * as dropLegacyPlaintextApiKey from './031_drop_legacy_plaintext_api_key.js'
import * as accountEntitlements from './032_account_entitlements.js'
import * as reportingFeedSyncs from './033_reporting_feed_syncs.js'
import * as baseDefaultChain from './034_base_default_chain.js'
import * as merchantCatalogSeedExpansion from './035_merchant_catalog_seed_expansion.js'
import * as executionRail from './036_execution_rail.js'
import * as merchantCatalogAssetTransferMethods from './037_merchant_catalog_asset_transfer_methods.js'
import * as agentRecipients from './038_agent_recipients.js'
import * as sessionScheduleWindow from './039_session_schedule_window.js'
import * as hybridAccounts from './041_hybrid_accounts.js'
import * as agentDelegations from './042_agent_delegations.js'
import * as delegationIntents from './043_delegation_intents.js'
import * as hybridAccountPasskeys from './044_hybrid_account_passkeys.js'
import * as dropSessionRailTables from './045_drop_session_rail_tables.js'
import * as singleSignerWaiver from './046_single_signer_waiver.js'
import * as merchantReceipts from './047_merchant_receipts.js'
import * as agentPassports from './048_agent_passports.js'
import * as agentPassportRevocation from './049_agent_passport_revocation.js'
import * as agentPassportRevocationIndex from './050_agent_passport_revocation_index.js'
import * as agentPassportAddresses from './051_agent_passport_addresses.js'
import * as agentConnectionSetupPassport from './052_agent_connection_setup_passport.js'
import * as paymentIntentBudgetDelegationHash from './053_payment_intent_budget_delegation_hash.js'
import * as relayerGasEvents from './054_relayer_gas_events.js'
import * as allowanceNonceWatermarks from './055_allowance_nonce_watermarks.js'
import * as multiPasskeyPerChain from './056_multi_passkey_per_chain.js'
import * as fixMppDemoCatalogUrl from './057_fix_mpp_demo_catalog_url.js'
import * as demoMerchantCatalog from './058_demo_merchant_catalog.js'
import * as retireMppDemoCatalog from './059_retire_mpp_demo_catalog.js'
import * as agentsArchivedAt from './060_agents_archived_at.js'
import * as outboundTxs from './061_outbound_txs.js'
import * as normalizePriceDisplay from './062_normalize_price_display.js'
import * as rateLimitCounters from './063_rate_limit_counters.js'
import * as labelStrandingFixture from './064_label_stranding_fixture.js'
import * as agentRekeys from './065_agent_rekeys.js'
import * as catalogSubmissions from './066_catalog_submissions.js'
import * as agentsMcpServerName from './067_agents_mcp_server_name.js'
import * as catalogLifecycle from './068_catalog_lifecycle.js'
import * as dropSafeApproverMetadata from './069_drop_safe_approver_metadata.js'
import * as dropApprovalRequests from './070_drop_approval_requests.js'
import * as dropAllowanceNonceWatermarks from './071_drop_allowance_nonce_watermarks.js'
import * as paymentIntentsSettlementIndexes from './072_payment_intents_settlement_indexes.js'
import * as dropX402ResourceTables from './073_drop_x402_resource_tables.js'
import * as agentConnectionSetupSource from './074_agent_connection_setup_source.js'
import * as dropInertSafeRailSchema from './075_drop_inert_safe_rail_schema.js'
import * as viaMarker from './076_via_marker.js'
import * as setupRunMode from './077_setup_run_mode.js'
import * as deviceAuthorizations from './078_device_authorizations.js'
import * as schemaLocalConstraintRepair from './079_schema_local_constraint_repair.js'
import * as accountingConnections from './080_accounting_connections.js'
import * as dropFortnoxConnectionsRetired from './081_drop_fortnox_connections_retired.js'
import * as evidenceLedgerFxRates from './082_evidence_ledger_fx_rates.js'
import * as dropDeadSafeRailTables from './083_drop_dead_safe_rail_tables.js'
import * as renameUserSafesToSmartAccounts from './084_rename_user_safes_to_smart_accounts.js'
import * as accountTypeLegacySafe from './085_account_type_legacy_safe.js'
import * as paymentRefusals from './086_payment_refusals.js'
import * as paymentRefusalsSourceHosted from './087_payment_refusals_source_hosted.js'
import * as merchants from './088_merchants.js'
import * as marketplaceProspects from './089_marketplace_prospects.js'
import * as displayCurrencySek from './090_display_currency_sek.js'
import * as userCurrencyPreferenceSekDefault from './091_user_currency_preference_sek_default.js'
import * as accountingWebhookDeliveries from './092_accounting_webhook_deliveries.js'
import * as agentLabels from './093_agent_labels.js'
import * as agentOrganizations from './094_agent_organizations.js'
import * as agentTaskBudgets from './095_agent_task_budgets.js'
import * as agentPassportsUidRepairConfirmedAt from './096_agent_passports_uid_repair_confirmed_at.js'
import * as inboundTransfers from './097_inbound_transfers.js'
import * as ownerCompanyDetails from './098_owner_company_details.js'
import * as agentPassportsUidRepairNextAt from './099_agent_passports_uid_repair_next_at.js'
import * as agentSubBudgets from './100_agent_sub_budgets.js'
import * as merchantPayTo from './101_merchant_pay_to.js'
import * as delistSkipSettleCatalogRow from './102_delist_skip_settle_catalog_row.js'
import * as agentTaxDeclarationOptIn from './103_agent_tax_declaration_opt_in.js'
import * as opsAccessLog from './104_ops_access_log.js'
import * as submissionReconcileExpressionIndex from './105_submission_reconcile_expression_index.js'
import * as feedback from './106_feedback.js'
import * as catalogCallSemantics from './108_catalog_call_semantics.js'
import * as deliveryReference from './107_delivery_reference.js'
import * as machinePaymentDeliveryReports from './109_machine_payment_delivery_reports.js'
import * as sponsoredUseropGasEvents from './110_sponsored_userop_gas_events.js'
import * as attentionDismissals from './111_attention_dismissals.js'
import * as agentSupersededBy from './112_agent_superseded_by.js'
import * as syncDocumentKind from './113_sync_document_kind.js'
import * as smartAccountDeploySalt from './114_smart_account_deploy_salt.js'
import * as feedbackExpiresAtFixedWindow from './115_feedback_expires_at_fixed_window.js'
import * as ownerTransfers from './116_owner_transfers.js'
import * as merchantCatalogSource from './117_merchant_catalog_source.js'
import * as attentionAcknowledgements from './118_attention_acknowledgements.js'
import * as paymentRefusalsBudgetEndedAt from './119_payment_refusals_budget_ended_at.js'
import * as paymentIntentsFailedAt from './120_payment_intents_failed_at.js'
import * as agentsAvatarTint from './121_agents_avatar_tint.js'
import * as agentsAvatarTintSupersededHolds from './122_agents_avatar_tint_superseded_holds.js'
import * as purchaseCorrelationKey from './123_purchase_correlation_key.js'
import * as userVisits from './124_user_visits.js'
import * as anchorCalldataCallSemantics from './125_anchor_calldata_call_semantics.js'
import * as merchantServices from './126_merchant_services.js'
import * as merchantKeys from './127_merchant_keys.js'
import * as inboundTransferIdentity from './128_inbound_transfer_identity.js'
import * as ownerCompanyDetailsCheckoutFields from './129_owner_company_details_checkout_fields.js'
import * as merchantCatalogue from './130_merchant_catalogue.js'
// 130 is #4945's (130_merchant_catalogue.ts); this one is 131.
import * as merchantSales from './131_merchant_sales.js'
import * as inboundTransfersAccountTime from './132_inbound_transfers_account_time.js'
import * as inboundTransfersOwnFlagBackfill from './133_inbound_transfers_own_flag_backfill.js'
import * as merchantDepositAddresses from './134_merchant_deposit_addresses.js'
// #4871: the per-agent checkout-details sharing switch (epic #4868).
import * as agentCheckoutDetailsSharing from './135_agent_checkout_details_sharing.js'
import * as catalogSubmissionsHttp from './136_catalog_submissions_http.js'
import * as catalogSubmissionProof from './137_catalog_submission_proof.js'

/**
 * The shape every entry in `migrations` must have.
 *
 * `version` and `up` are required; `down` is deliberately NOT part of the
 * contract — the runner never calls it (only tests and hand-run rollbacks do),
 * and roughly half the migrations here do not export one.
 *
 * ## The transactional opt-out (#2150)
 *
 * `migrate.ts` wraps every migration in `BEGIN`/`COMMIT` by default, which is
 * what makes a failed migration a non-event: the work and the
 * `schema_migrations` row roll back together and the next boot retries from a
 * clean schema. A handful of Postgres statements cannot run there at all —
 * `CREATE INDEX CONCURRENTLY` and `DROP INDEX CONCURRENTLY` raise SQLSTATE
 * `25001` ("cannot run inside a transaction block"), and so do
 * `REINDEX CONCURRENTLY`, `VACUUM` and `ALTER SYSTEM`. Before #2150 that made
 * a lock-free index build impossible: every index migration took a `SHARE`
 * lock and blocked writes for the whole build (PR #2149 measured ~6.0 s on a
 * 200 000-row `payment_intents`).
 *
 * A migration opts out with a LITERAL `false`:
 *
 * ```ts
 * export const transactional = false
 * export const nonTransactionalReason =
 *   'CREATE INDEX CONCURRENTLY cannot run inside a transaction block (25001)'
 * ```
 *
 * The two exports are ONE decision, so the type makes them one: the union
 * below means a migration declaring `transactional = false` without a reason
 * does not compile. Absence means transactional — the dangerous mode is
 * opt-in, never the default a forgotten export lands you in.
 *
 * **Read `migrate.ts`'s header before writing one.** Outside a transaction the
 * runner cannot roll anything back, so it trades rollback for detection: the
 * bookkeeping row is written `status = 'running'` BEFORE `up()` and promoted
 * to `'applied'` after, and a `'running'` row left behind by a crash stops the
 * next boot dead with an operator recovery message rather than being retried
 * blind. `up()` must therefore be written to be re-runnable after a partial
 * failure — for index builds use `createIndexConcurrently()` from
 * `../concurrent-index.js`, which handles the INVALID index a failed
 * `CONCURRENTLY` build leaves behind.
 */
export type Migration = {
  version: string
  up: (client: PoolClient) => Promise<void>
} & (
  | { transactional?: true; nonTransactionalReason?: undefined }
  | { transactional: false; nonTransactionalReason: string }
)

/**
 * All migrations, in execution order.
 * Add new migrations here — versions must be unique and sortable.
 * Convention: `NNN_short_description.ts` where NNN is zero-padded.
 */
export const migrations: Migration[] = [
  initial,
  selfSignAgents,
  selfSignPaymentIntents,
  x402Resources,
  simplifyPolicy,
  dashboardOverview,
  userPasskeys,
  accountDefaultName,
  userName,
  ownerAliases,
  x402StandardMetadata,
  approvalRequestSource,
  machinePaymentMetadata,
  machinePaymentReconciliationEvents,
  machinePaymentEvidence,
  agentToolInvocations,
  agentLastSeen,
  agentConnectionSetups,
  machinePaymentApprovalEvidenceRefs,
  merchantCatalog,
  sendIdempotencyKey,
  onboardingEvents,
  delegateSweeps,
  delegateSweepTxHashIndex,
  safeApproverMetadata,
  catalogConsecutiveFailures,
  machinePaymentBookTimeFx,
  fortnoxConnections,
  merchantAccountOverrides,
  paymentFees,
  merchantCatalogCountry,
  dropLegacyPlaintextApiKey,
  accountEntitlements,
  reportingFeedSyncs,
  baseDefaultChain,
  merchantCatalogSeedExpansion,
  executionRail,
  merchantCatalogAssetTransferMethods,
  agentRecipients,
  sessionScheduleWindow,
  hybridAccounts,
  agentDelegations,
  delegationIntents,
  hybridAccountPasskeys,
  dropSessionRailTables,
  singleSignerWaiver,
  merchantReceipts,
  agentPassports,
  agentPassportRevocation,
  agentPassportRevocationIndex,
  agentPassportAddresses,
  agentConnectionSetupPassport,
  paymentIntentBudgetDelegationHash,
  relayerGasEvents,
  allowanceNonceWatermarks,
  multiPasskeyPerChain,
  fixMppDemoCatalogUrl,
  demoMerchantCatalog,
  retireMppDemoCatalog,
  agentsArchivedAt,
  outboundTxs,
  normalizePriceDisplay,
  rateLimitCounters,
  labelStrandingFixture,
  agentRekeys,
  catalogSubmissions,
  agentsMcpServerName,
  catalogLifecycle,
  dropSafeApproverMetadata,
  dropApprovalRequests,
  dropAllowanceNonceWatermarks,
  paymentIntentsSettlementIndexes,
  dropX402ResourceTables,
  agentConnectionSetupSource,
  dropInertSafeRailSchema,
  viaMarker,
  setupRunMode,
  deviceAuthorizations,
  schemaLocalConstraintRepair,
  accountingConnections,
  dropFortnoxConnectionsRetired,
  evidenceLedgerFxRates,
  dropDeadSafeRailTables,
  renameUserSafesToSmartAccounts,
  accountTypeLegacySafe,
  paymentRefusals,
  paymentRefusalsSourceHosted,
  merchants,
  marketplaceProspects,
  displayCurrencySek,
  userCurrencyPreferenceSekDefault,
  accountingWebhookDeliveries,
  agentLabels,
  agentOrganizations,
  agentTaskBudgets,
  agentPassportsUidRepairConfirmedAt,
  inboundTransfers,
  ownerCompanyDetails,
  agentPassportsUidRepairNextAt,
  agentSubBudgets,
  merchantPayTo,
  delistSkipSettleCatalogRow,
  agentTaxDeclarationOptIn,
  opsAccessLog,
  submissionReconcileExpressionIndex,
  feedback,
  deliveryReference,
  catalogCallSemantics,
  machinePaymentDeliveryReports,
  sponsoredUseropGasEvents,
  attentionDismissals,
  agentSupersededBy,
  syncDocumentKind,
  smartAccountDeploySalt,
  feedbackExpiresAtFixedWindow,
  ownerTransfers,
  merchantCatalogSource,
  attentionAcknowledgements,
  paymentRefusalsBudgetEndedAt,
  paymentIntentsFailedAt,
  agentsAvatarTint,
  agentsAvatarTintSupersededHolds,
  purchaseCorrelationKey,
  userVisits,
  anchorCalldataCallSemantics,
  merchantServices,
  merchantKeys,
  inboundTransferIdentity,
  ownerCompanyDetailsCheckoutFields,
  // #4899: takes the next free number after 128 (#4903) and 129 (#4870),
  // both on dev now. Kept in sorted order.
  merchantCatalogue,
  // 130 is #4945's (merchant_catalogue), which merges first.
  merchantSales,
  // #4897 (reads): the access path for one account's transfers by time.
  inboundTransfersAccountTime,
  // #4897 (reads): one-time own-flag backfill of existing rows.
  inboundTransfersOwnFlagBackfill,
  // #4952: the Stripe deposit-address registry.
  merchantDepositAddresses,
  // #4871: the per-agent checkout-details sharing switch (epic #4868).
  agentCheckoutDetailsSharing,
  // #5249: the call shape and network of a plain-HTTP self-submitted listing.
  catalogSubmissionsHttp,
  // #5262: what the recurring domain-proof check of a listed row needs.
  catalogSubmissionProof,
]
