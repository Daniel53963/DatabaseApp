DROP TABLE IF EXISTS audit_logs, usage_counters, invoices, payment_transactions, subscription_events, subscriptions,
  plan_entitlements, plans, organization_modules, module_catalog, consent_records, platform_admins, organization_settings,
  organization_memberships, role_permissions, roles, permissions, organizations, users CASCADE;
DROP FUNCTION IF EXISTS audit_append_only, check_membership_role, set_updated_at, app_platform, app_org CASCADE;
