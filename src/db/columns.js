// How record fields become database columns. Shared by the SQL generator and the migrator
// so the two can never disagree about a column name.
const RESERVED = new Set(['group', 'order', 'user', 'limit', 'table', 'column', 'check', 'default', 'desc', 'end', 'from', 'index', 'offset', 'primary', 'references', 'select', 'to', 'type', 'unique', 'where', 'all', 'any', 'as', 'in', 'on', 'or', 'and', 'not', 'null']);
const plain = (s) => s.replace(/([A-Z])/g, '_$1').toLowerCase();
// A field called "group" becomes column "group_name". Links keep the plain name: "group" -> "group_id".
const columnFor = (field) => (field.type === 'ref' ? `${plain(field.key)}_id` : (RESERVED.has(plain(field.key)) ? `${plain(field.key)}_name` : plain(field.key)));
// "departments" exists in two modules; the staff one gets its own table.
const tableFor = (mod, ent) => (ent === 'departments' && mod === 'staff_and_payroll' ? 'departments_staff' : ent);
module.exports = { columnFor, tableFor, plain };
