-- 001_core: identity, tenancy, roles, modules, plans, billing, audit.
-- Every tenant-owned table carries organization_id and has row-level security (RLS) as a second
-- line of defence behind the server-side checks. The app sets, inside each transaction:
--   SET LOCAL app.organization_id = '<uuid>'   (normal requests)
--   SET LOCAL app.platform = 'on'              (platform staff and migration jobs only)

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE FUNCTION app_org() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.organization_id', true), '')::uuid $$;
CREATE FUNCTION app_platform() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.platform', true), '') = 'on' $$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------- identity and tenancy ----------
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_provider varchar(30) NOT NULL DEFAULT 'firebase',
  auth_subject varchar(255) NOT NULL UNIQUE,
  email citext NOT NULL,
  display_name varchar(160),
  phone varchar(40),
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_email_idx ON users (email);

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(180) NOT NULL,
  slug citext UNIQUE,
  organization_type varchar(30) NOT NULL CHECK (organization_type IN ('school','hospital','shop','company','hotel','church','ngo','other')),
  status varchar(24) NOT NULL DEFAULT 'active' CHECK (status IN ('pending_setup','active','past_due','suspended','closed')),
  status_reason text,
  status_changed_at timestamptz,
  status_changed_by uuid REFERENCES users (id),
  timezone varchar(64) NOT NULL DEFAULT 'Africa/Lagos',
  currency char(3) NOT NULL DEFAULT 'NGN',
  logo_file_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

CREATE TABLE permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permission_key varchar(100) NOT NULL UNIQUE,
  description text NOT NULL,
  scope varchar(20) NOT NULL DEFAULT 'organization' CHECK (scope IN ('organization', 'platform'))
);

-- System roles have organization_id NULL; custom roles belong to one organization.
CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations (id) ON DELETE CASCADE,
  role_key varchar(80) NOT NULL,
  name varchar(100) NOT NULL,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((organization_id IS NULL) = is_system)
);
CREATE UNIQUE INDEX roles_system_key_uq ON roles (role_key) WHERE organization_id IS NULL;
CREATE UNIQUE INDEX roles_org_key_uq ON roles (organization_id, role_key) WHERE organization_id IS NOT NULL;
CREATE UNIQUE INDEX roles_org_name_uq ON roles (organization_id, lower(name)) WHERE organization_id IS NOT NULL;

CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES permissions (id),
  PRIMARY KEY (role_id, permission_id)
);

-- One organization per account, one role per membership (the current product model).
CREATE TABLE organization_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id),
  role_id uuid NOT NULL REFERENCES roles (id),
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','suspended','removed')),
  invited_by uuid REFERENCES users (id),
  joined_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id),
  UNIQUE (user_id)
);
CREATE INDEX memberships_org_idx ON organization_memberships (organization_id, status);

-- A membership may only use a system role or a custom role of its own organization.
CREATE FUNCTION check_membership_role() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r_org uuid;
BEGIN
  SELECT organization_id INTO r_org FROM roles WHERE id = NEW.role_id;
  IF r_org IS NOT NULL AND r_org <> NEW.organization_id THEN
    RAISE EXCEPTION 'role % belongs to another organization', NEW.role_id USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memberships_role_check BEFORE INSERT OR UPDATE OF role_id, organization_id ON organization_memberships
  FOR EACH ROW EXECUTE FUNCTION check_membership_role();

CREATE TABLE organization_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL UNIQUE REFERENCES organizations (id) ON DELETE CASCADE,
  settings jsonb NOT NULL DEFAULT '{}',
  locale varchar(12) NOT NULL DEFAULT 'en-NG',
  date_format varchar(24) NOT NULL DEFAULT 'DD/MM/YYYY',
  notification_preferences jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users (id),
  role varchar(24) NOT NULL CHECK (role IN ('super_admin','support_admin','billing_admin')),
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id),
  organization_id uuid REFERENCES organizations (id),
  notice_version varchar(40) NOT NULL,
  consent_type varchar(40) NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  source varchar(40) NOT NULL DEFAULT 'web'
);

-- ---------- modules ----------
CREATE TABLE module_catalog (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_key varchar(80) NOT NULL UNIQUE,
  name varchar(120) NOT NULL,
  description text,
  version integer NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  metadata jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE organization_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  module_id uuid NOT NULL REFERENCES module_catalog (id),
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  activated_at timestamptz,
  deactivated_at timestamptz,
  UNIQUE (organization_id, module_id)
);

-- ---------- plans, subscriptions, payments ----------
CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_key varchar(40) NOT NULL UNIQUE,
  name varchar(80) NOT NULL,
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'NGN',
  billing_interval varchar(20) NOT NULL CHECK (billing_interval IN ('none','trial','month')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- limit_value NULL with enabled = true means unlimited.
CREATE TABLE plan_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  entitlement_key varchar(80) NOT NULL,
  limit_value bigint CHECK (limit_value IS NULL OR limit_value >= 0),
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE (plan_id, entitlement_key)
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES plans (id),
  status varchar(24) NOT NULL CHECK (status IN ('trial','active','past_due','grace_period','cancelled','expired')),
  started_at timestamptz NOT NULL DEFAULT now(),
  current_period_start timestamptz,
  current_period_end timestamptz,
  trial_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
-- At most one live subscription per organization; history rows stay.
CREATE UNIQUE INDEX subscriptions_one_live_uq ON subscriptions (organization_id)
  WHERE status IN ('trial','active','past_due','grace_period');

CREATE TABLE subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  event_type varchar(60) NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  actor_user_id uuid REFERENCES users (id),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, subscription_id) REFERENCES subscriptions (organization_id, id)
);

CREATE TABLE payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  subscription_id uuid,
  plan_id uuid NOT NULL REFERENCES plans (id),
  provider varchar(30) NOT NULL DEFAULT 'paystack',
  provider_reference varchar(150) NOT NULL UNIQUE,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'NGN',
  status varchar(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','success','failed','abandoned','reversed')),
  initiated_by uuid REFERENCES users (id),
  verified_at timestamptz,
  raw_safe_metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, subscription_id) REFERENCES subscriptions (organization_id, id)
);
CREATE INDEX payments_org_idx ON payment_transactions (organization_id, created_at DESC);

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  subscription_id uuid,
  invoice_number varchar(60) NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'NGN',
  status varchar(20) NOT NULL CHECK (status IN ('draft','issued','paid','void')),
  issued_at timestamptz,
  due_at timestamptz,
  paid_at timestamptz,
  UNIQUE (organization_id, invoice_number),
  FOREIGN KEY (organization_id, subscription_id) REFERENCES subscriptions (organization_id, id)
);

CREATE TABLE usage_counters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  metric_key varchar(80) NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  quantity bigint NOT NULL DEFAULT 0,
  UNIQUE (organization_id, metric_key, period_start, period_end)
);

-- ---------- audit (append-only) ----------
-- organization_id NULL = a platform-level event. Never store passwords, tokens or record contents here.
CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations (id),
  actor_user_id uuid REFERENCES users (id),
  action varchar(100) NOT NULL,
  entity_type varchar(100),
  entity_id uuid,
  request_id varchar(100),
  outcome varchar(20) NOT NULL DEFAULT 'success',
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_org_idx ON audit_logs (organization_id, created_at DESC);

CREATE FUNCTION audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND coalesce(current_setting('app.retention_job', true), '') = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_append_only();

-- ---------- row-level security ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organization_memberships','organization_settings','organization_modules','subscriptions',
                           'subscription_events','payment_transactions','invoices','usage_counters','consent_records']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_org() OR app_platform()) WITH CHECK (organization_id = app_org() OR app_platform())', t);
  END LOOP;
END $$;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations USING (id = app_org() OR app_platform()) WITH CHECK (id = app_org() OR app_platform());

-- System roles (organization_id NULL) are readable by everyone; custom roles only by their organization.
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
CREATE POLICY role_read ON roles FOR SELECT USING (organization_id IS NULL OR organization_id = app_org() OR app_platform());
CREATE POLICY role_write ON roles FOR ALL USING (organization_id = app_org() OR app_platform()) WITH CHECK (organization_id = app_org() OR app_platform());

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON audit_logs FOR SELECT USING (organization_id = app_org() OR app_platform());
CREATE POLICY audit_insert ON audit_logs FOR INSERT WITH CHECK (organization_id = app_org() OR app_platform());

CREATE TRIGGER orgs_touch BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER memberships_touch BEFORE UPDATE ON organization_memberships FOR EACH ROW EXECUTE FUNCTION set_updated_at();
