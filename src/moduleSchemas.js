// What each module stores. One definition drives validation on the server AND the forms in the app.
// Field types: text, longtext, number, date (YYYY-MM-DD), select, email, phone.
// title/subtitle say which fields show on the list. Keep personal details out of audit logs.

const f = (key, label, type = 'text', extra = {}) => ({ key, label, type, ...extra });

const MODULE_ENTITIES = {
  students_and_classes: {
    students: { label: 'Student', plural: 'Students', title: 'fullName', subtitle: 'className', fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('className', 'Class'), f('gender', 'Gender', 'select', { options: ['Female', 'Male'] }),
      f('dateOfBirth', 'Date of birth', 'date'), f('guardianName', 'Parent or guardian'), f('guardianPhone', 'Guardian phone', 'phone'), f('notes', 'Notes', 'longtext')] },
    classes: { label: 'Class', plural: 'Classes', title: 'name', subtitle: 'teacher', fields: [
      f('name', 'Class name', 'text', { required: true }), f('teacher', 'Class teacher'), f('capacity', 'Capacity', 'number')] },
  },
  patients_and_appointments: {
    patients: { label: 'Patient', plural: 'Patients', title: 'fullName', subtitle: 'phone', fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('phone', 'Phone', 'phone'), f('gender', 'Gender', 'select', { options: ['Female', 'Male'] }),
      f('dateOfBirth', 'Date of birth', 'date'), f('bloodGroup', 'Blood group', 'select', { options: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] }), f('notes', 'Notes', 'longtext')] },
    appointments: { label: 'Appointment', plural: 'Appointments', title: 'patientName', subtitle: 'date', fields: [
      f('patientName', 'Patient name', 'text', { required: true }), f('date', 'Date', 'date', { required: true }), f('time', 'Time'),
      f('doctor', 'Doctor'), f('status', 'Status', 'select', { options: ['Scheduled', 'Completed', 'Cancelled'] }), f('reason', 'Reason', 'longtext')] },
  },
  inventory_and_sales: {
    products: { label: 'Product', plural: 'Products', title: 'name', subtitle: 'quantity', fields: [
      f('name', 'Product name', 'text', { required: true }), f('sku', 'Code or SKU'), f('price', 'Price', 'number'), f('quantity', 'In stock', 'number'), f('category', 'Category')] },
    sales: { label: 'Sale', plural: 'Sales', title: 'item', subtitle: 'date', fields: [
      f('item', 'Item sold', 'text', { required: true }), f('date', 'Date', 'date', { required: true }), f('quantity', 'Quantity', 'number'),
      f('amount', 'Amount', 'number'), f('customer', 'Customer')] },
  },
  rooms_and_bookings: {
    rooms: { label: 'Room', plural: 'Rooms', title: 'number', subtitle: 'roomType', fields: [
      f('number', 'Room number', 'text', { required: true }), f('roomType', 'Type'), f('rate', 'Rate per night', 'number'),
      f('status', 'Status', 'select', { options: ['Available', 'Occupied', 'Cleaning', 'Out of service'] })] },
    bookings: { label: 'Booking', plural: 'Bookings', title: 'guestName', subtitle: 'checkIn', fields: [
      f('guestName', 'Guest name', 'text', { required: true }), f('room', 'Room'), f('checkIn', 'Check in', 'date', { required: true }),
      f('checkOut', 'Check out', 'date'), f('phone', 'Phone', 'phone'), f('status', 'Status', 'select', { options: ['Reserved', 'Checked in', 'Checked out', 'Cancelled'] })] },
  },
  members_and_giving: {
    congregants: { label: 'Member', plural: 'Members', title: 'fullName', subtitle: 'phone', fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('phone', 'Phone', 'phone'), f('email', 'Email', 'email'),
      f('address', 'Address'), f('joinedOn', 'Joined on', 'date')] },
    giving: { label: 'Offering', plural: 'Giving', title: 'giver', subtitle: 'date', fields: [
      f('giver', 'Given by', 'text', { required: true }), f('date', 'Date', 'date', { required: true }), f('amount', 'Amount', 'number', { required: true }),
      f('kind', 'Kind', 'select', { options: ['Offering', 'Tithe', 'Donation', 'Other'] }), f('note', 'Note')] },
  },
  projects_and_donors: {
    projects: { label: 'Project', plural: 'Projects', title: 'name', subtitle: 'status', fields: [
      f('name', 'Project name', 'text', { required: true }), f('status', 'Status', 'select', { options: ['Planned', 'Active', 'Completed', 'On hold'] }),
      f('budget', 'Budget', 'number'), f('startDate', 'Start date', 'date'), f('endDate', 'End date', 'date'), f('summary', 'Summary', 'longtext')] },
    donors: { label: 'Donor', plural: 'Donors', title: 'name', subtitle: 'email', fields: [
      f('name', 'Donor name', 'text', { required: true }), f('email', 'Email', 'email'), f('phone', 'Phone', 'phone'),
      f('totalGiven', 'Total given', 'number'), f('notes', 'Notes', 'longtext')] },
  },
  staff_and_payroll: {
    employees: { label: 'Employee', plural: 'Employees', title: 'fullName', subtitle: 'jobTitle', fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('jobTitle', 'Job title'), f('department', 'Department'),
      f('phone', 'Phone', 'phone'), f('email', 'Email', 'email'), f('startDate', 'Start date', 'date'), f('monthlySalary', 'Monthly salary', 'number')] },
    payruns: { label: 'Pay run', plural: 'Pay runs', title: 'period', subtitle: 'total', fields: [
      f('period', 'Period (e.g. March 2027)', 'text', { required: true }), f('payDate', 'Pay date', 'date'), f('total', 'Total paid', 'number'),
      f('status', 'Status', 'select', { options: ['Draft', 'Paid'] }), f('note', 'Note', 'longtext')] },
  },
  attendance: {
    people: { label: 'Person', plural: 'People', title: 'fullName', subtitle: 'group', fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('group', 'Group or class')] },
    sessions: { label: 'Session', plural: 'Sessions', title: 'title', subtitle: 'date', fields: [
      f('title', 'Title', 'text', { required: true }), f('date', 'Date', 'date', { required: true }), f('present', 'Number present', 'number'),
      f('absent', 'Number absent', 'number'), f('note', 'Note', 'longtext')] },
  },
};

// Defaults used by every field type. Strings are capped so one record can never be huge.
const LIMITS = { text: 200, longtext: 2000, phone: 30, email: 200, select: 50 };

module.exports = { MODULE_ENTITIES, LIMITS };
