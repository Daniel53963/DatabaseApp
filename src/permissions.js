// Central definition of every permission, built-in role, organization type and module.
// Routes check PERMISSIONS; roles map to lists of them. Nothing else defines access.

const PERMISSIONS = {
  'organization.read': 'View organization details',
  'organization.manage': 'Edit organization details',
  'members.read': 'View members',
  'members.manage': 'Invite members, change their role or status',
  'roles.read': 'View roles',
  'roles.manage': 'Create, edit and delete custom roles',
  'modules.read': 'View modules',
  'modules.manage': 'Activate or deactivate modules',
  'audit.read': 'View the audit log',
  'records.read': 'View module records',
  'records.write': 'Create and edit module records',
};

const ALL_PERMISSIONS = Object.keys(PERMISSIONS);

const BUILT_IN_ROLES = {
  org_admin: { name: 'Organization Admin', permissions: ALL_PERMISSIONS },
  manager: {
    name: 'Manager',
    permissions: [
      'organization.read', 'members.read', 'roles.read', 'modules.read',
      'records.read', 'records.write',
    ],
  },
  staff: {
    name: 'Staff',
    permissions: ['organization.read', 'modules.read', 'records.read', 'records.write'],
  },
  viewer: {
    name: 'Viewer',
    permissions: ['organization.read', 'modules.read', 'records.read'],
  },
};

const ORGANIZATION_TYPES = [
  'school', 'hospital', 'shop', 'company', 'hotel', 'church', 'ngo', 'other',
];

// The catalog of modules an organization can switch on. For now this is the switch
// and its security; the data screens for each module come in later slices.
const MODULES = {
  students_and_classes: { name: 'Students & Classes', description: 'Students, classes, results', suggestedFor: ['school'] },
  patients_and_appointments: { name: 'Patients & Appointments', description: 'Patient records and bookings', suggestedFor: ['hospital'] },
  inventory_and_sales: { name: 'Inventory & Sales', description: 'Stock, products and sales', suggestedFor: ['shop'] },
  rooms_and_bookings: { name: 'Rooms & Bookings', description: 'Rooms, reservations, guests', suggestedFor: ['hotel'] },
  members_and_giving: { name: 'Members & Giving', description: 'Congregation and offerings', suggestedFor: ['church'] },
  projects_and_donors: { name: 'Projects & Donors', description: 'Projects, donors, grants', suggestedFor: ['ngo'] },
  staff_and_payroll: { name: 'Staff & Payroll', description: 'Employees and payroll', suggestedFor: ['company', 'school', 'hospital', 'hotel'] },
  attendance: { name: 'Attendance', description: 'Attendance tracking', suggestedFor: ['school', 'company'] },
};

const PLATFORM_ROLES = ['super_admin', 'support_admin', 'billing_admin'];

module.exports = {
  PERMISSIONS, ALL_PERMISSIONS, BUILT_IN_ROLES, ORGANIZATION_TYPES, MODULES, PLATFORM_ROLES,
};
