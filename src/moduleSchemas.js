// What each module stores. One definition drives validation on the server, the forms in the app,
// and the reports. Field types: text, longtext, number, date (YYYY-MM-DD), select, email, phone.
//   title / subtitle : which fields show on the list
//   groupBy          : fields the Reports screen counts and charts (e.g. students by department)
//   sum              : a number field the Reports screen adds up
// Keep personal details out of audit logs (the audit log never stores record contents).

const f = (key, label, type = 'text', extra = {}) => ({ key, label, type, ...extra });

const LEVELS = ['ND I', 'ND II', 'HND I', 'HND II', '100 Level', '200 Level', '300 Level', '400 Level', '500 Level'];
const GRADES = ['A', 'B', 'C', 'D', 'E', 'F'];
const SEMESTERS = ['First', 'Second'];
const GENDER = ['Female', 'Male'];

const MODULE_ENTITIES = {
  students_and_classes: {
    students: { label: 'Student', plural: 'Students', title: 'fullName', subtitle: 'department', groupBy: ['department', 'level', 'status', 'gender'], fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('matricNo', 'Matric or admission number'), f('department', 'Department', 'ref', { ref: 'departments' }),
      f('level', 'Level', 'select', { options: LEVELS }), f('className', 'Class or arm', 'ref', { ref: 'classes' }), f('gender', 'Gender', 'select', { options: GENDER }),
      f('status', 'Status', 'select', { options: ['Active', 'Graduated', 'Suspended', 'Withdrawn'] }),
      f('dateOfBirth', 'Date of birth', 'date'), f('guardianName', 'Parent or guardian'), f('guardianPhone', 'Guardian phone', 'phone'), f('notes', 'Notes', 'longtext')] },
    lecturers: { label: 'Lecturer', plural: 'Lecturers', title: 'fullName', subtitle: 'department', groupBy: ['department', 'status'], fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('staffNo', 'Staff number'), f('department', 'Department', 'ref', { ref: 'departments' }),
      f('email', 'Email', 'email'), f('phone', 'Phone', 'phone'), f('status', 'Status', 'select', { options: ['Active', 'On leave', 'Retired'] })] },
    departments: { label: 'Department', plural: 'Departments', title: 'name', subtitle: 'head', fields: [
      f('name', 'Department name', 'text', { required: true }), f('code', 'Code'), f('head', 'Head of department')] },
    courses: { label: 'Course', plural: 'Courses', title: 'code', subtitle: 'title', groupBy: ['department', 'semester'], fields: [
      f('code', 'Course code', 'text', { required: true }), f('title', 'Course title', 'text', { required: true }), f('department', 'Department', 'ref', { ref: 'departments' }),
      f('units', 'Credit units', 'number'), f('level', 'Level', 'select', { options: LEVELS }), f('semester', 'Semester', 'select', { options: SEMESTERS })] },
    registrations: { label: 'Registration', plural: 'Registrations', title: 'studentName', subtitle: 'courseCode', groupBy: ['courseCode', 'session'], fields: [
      f('studentName', 'Student', 'ref', { required: true, ref: 'students' }), f('courseCode', 'Course', 'ref', { required: true, ref: 'courses' }),
      f('session', 'Session (e.g. 2026/2027)'), f('semester', 'Semester', 'select', { options: SEMESTERS })] },
    results: { label: 'Result', plural: 'Results', title: 'studentName', subtitle: 'courseCode', groupBy: ['grade'], fields: [
      f('studentName', 'Student', 'ref', { required: true, ref: 'students' }), f('courseCode', 'Course', 'ref', { required: true, ref: 'courses' }),
      f('score', 'Score', 'number'), f('grade', 'Grade', 'select', { options: GRADES }), f('session', 'Session (e.g. 2026/2027)')] },
    classes: { label: 'Class', plural: 'Classes', title: 'name', subtitle: 'teacher', fields: [
      f('name', 'Class name', 'text', { required: true }), f('teacher', 'Class teacher'), f('capacity', 'Capacity', 'number')] },
  },
  patients_and_appointments: {
    patients: { label: 'Patient', plural: 'Patients', title: 'fullName', subtitle: 'phone', groupBy: ['gender', 'bloodGroup'], fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('phone', 'Phone', 'phone'), f('gender', 'Gender', 'select', { options: GENDER }),
      f('dateOfBirth', 'Date of birth', 'date'), f('bloodGroup', 'Blood group', 'select', { options: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] }), f('notes', 'Notes', 'longtext')] },
    appointments: { label: 'Appointment', plural: 'Appointments', title: 'patientName', subtitle: 'date', groupBy: ['status', 'doctor'], fields: [
      f('patientName', 'Patient', 'ref', { required: true, ref: 'patients' }), f('date', 'Date', 'date', { required: true }), f('time', 'Time'),
      f('doctor', 'Doctor', 'ref', { ref: 'doctors' }), f('status', 'Status', 'select', { options: ['Scheduled', 'Completed', 'Cancelled'] }), f('reason', 'Reason', 'longtext')] },
    doctors: { label: 'Doctor', plural: 'Doctors', title: 'fullName', subtitle: 'specialty', groupBy: ['specialty'], fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('specialty', 'Specialty'), f('phone', 'Phone', 'phone'), f('email', 'Email', 'email')] },
    bills: { label: 'Bill', plural: 'Bills', title: 'patientName', subtitle: 'status', groupBy: ['status'], sum: { key: 'amount', label: 'Total billed' }, fields: [
      f('patientName', 'Patient', 'ref', { required: true, ref: 'patients' }), f('date', 'Date', 'date', { required: true }), f('amount', 'Amount', 'number', { required: true }),
      f('status', 'Status', 'select', { options: ['Paid', 'Part paid', 'Unpaid'] }), f('note', 'Note')] },
  },
  inventory_and_sales: {
    products: { label: 'Product', plural: 'Products', title: 'name', subtitle: 'quantity', groupBy: ['category'], sum: { key: 'quantity', label: 'Items in stock' }, fields: [
      f('name', 'Product name', 'text', { required: true }), f('sku', 'Code or SKU'), f('price', 'Price', 'number'), f('quantity', 'In stock', 'number'), f('category', 'Category')] },
    sales: { label: 'Sale', plural: 'Sales', title: 'item', subtitle: 'date', groupBy: ['customer'], sum: { key: 'amount', label: 'Total sales' }, fields: [
      f('item', 'Item sold', 'ref', { required: true, ref: 'products' }), f('date', 'Date', 'date', { required: true }), f('quantity', 'Quantity', 'number'),
      f('amount', 'Amount', 'number'), f('customer', 'Customer', 'ref', { ref: 'customers' })] },
    customers: { label: 'Customer', plural: 'Customers', title: 'name', subtitle: 'phone', fields: [
      f('name', 'Customer name', 'text', { required: true }), f('phone', 'Phone', 'phone'), f('email', 'Email', 'email'), f('address', 'Address')] },
    suppliers: { label: 'Supplier', plural: 'Suppliers', title: 'name', subtitle: 'supplies', fields: [
      f('name', 'Supplier name', 'text', { required: true }), f('supplies', 'What they supply'), f('phone', 'Phone', 'phone'), f('email', 'Email', 'email')] },
  },
  rooms_and_bookings: {
    rooms: { label: 'Room', plural: 'Rooms', title: 'number', subtitle: 'roomType', groupBy: ['status', 'roomType'], fields: [
      f('number', 'Room number', 'text', { required: true }), f('roomType', 'Type'), f('rate', 'Rate per night', 'number'),
      f('status', 'Status', 'select', { options: ['Available', 'Occupied', 'Cleaning', 'Out of service'] })] },
    bookings: { label: 'Booking', plural: 'Bookings', title: 'guestName', subtitle: 'checkIn', groupBy: ['status'], fields: [
      f('guestName', 'Guest name', 'text', { required: true }), f('room', 'Room', 'ref', { ref: 'rooms' }), f('checkIn', 'Check in', 'date', { required: true }),
      f('checkOut', 'Check out', 'date'), f('phone', 'Phone', 'phone'), f('status', 'Status', 'select', { options: ['Reserved', 'Checked in', 'Checked out', 'Cancelled'] })] },
    guests: { label: 'Guest', plural: 'Guests', title: 'fullName', subtitle: 'phone', fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('phone', 'Phone', 'phone'), f('email', 'Email', 'email'), f('notes', 'Notes', 'longtext')] },
  },
  members_and_giving: {
    congregants: { label: 'Member', plural: 'Members', title: 'fullName', subtitle: 'phone', groupBy: ['group'], fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('phone', 'Phone', 'phone'), f('email', 'Email', 'email'),
      f('group', 'Group or department', 'ref', { ref: 'groups' }), f('address', 'Address'), f('joinedOn', 'Joined on', 'date')] },
    giving: { label: 'Offering', plural: 'Giving', title: 'giver', subtitle: 'date', groupBy: ['kind'], sum: { key: 'amount', label: 'Total given' }, fields: [
      f('giver', 'Given by', 'text', { required: true }), f('date', 'Date', 'date', { required: true }), f('amount', 'Amount', 'number', { required: true }),
      f('kind', 'Kind', 'select', { options: ['Offering', 'Tithe', 'Donation', 'Other'] }), f('note', 'Note')] },
    groups: { label: 'Group', plural: 'Groups', title: 'name', subtitle: 'leader', fields: [
      f('name', 'Group name', 'text', { required: true }), f('leader', 'Leader'), f('meetingDay', 'Meeting day')] },
    events: { label: 'Event', plural: 'Events', title: 'title', subtitle: 'date', sum: { key: 'attendance', label: 'Total attendance' }, fields: [
      f('title', 'Event', 'text', { required: true }), f('date', 'Date', 'date', { required: true }), f('location', 'Location'), f('attendance', 'Attendance', 'number')] },
  },
  projects_and_donors: {
    projects: { label: 'Project', plural: 'Projects', title: 'name', subtitle: 'status', groupBy: ['status'], sum: { key: 'budget', label: 'Total budget' }, fields: [
      f('name', 'Project name', 'text', { required: true }), f('status', 'Status', 'select', { options: ['Planned', 'Active', 'Completed', 'On hold'] }),
      f('budget', 'Budget', 'number'), f('startDate', 'Start date', 'date'), f('endDate', 'End date', 'date'), f('summary', 'Summary', 'longtext')] },
    donors: { label: 'Donor', plural: 'Donors', title: 'name', subtitle: 'email', sum: { key: 'totalGiven', label: 'Total given' }, fields: [
      f('name', 'Donor name', 'text', { required: true }), f('email', 'Email', 'email'), f('phone', 'Phone', 'phone'),
      f('totalGiven', 'Total given', 'number'), f('notes', 'Notes', 'longtext')] },
    grants: { label: 'Grant', plural: 'Grants', title: 'title', subtitle: 'donor', groupBy: ['status'], sum: { key: 'amount', label: 'Total grants' }, fields: [
      f('title', 'Grant title', 'text', { required: true }), f('donor', 'Donor', 'ref', { ref: 'donors' }), f('amount', 'Amount', 'number'),
      f('status', 'Status', 'select', { options: ['Pending', 'Awarded', 'Closed'] }), f('date', 'Date', 'date')] },
    volunteers: { label: 'Volunteer', plural: 'Volunteers', title: 'fullName', subtitle: 'role', groupBy: ['role'], fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('role', 'Role'), f('phone', 'Phone', 'phone'), f('email', 'Email', 'email')] },
  },
  staff_and_payroll: {
    employees: { label: 'Employee', plural: 'Employees', title: 'fullName', subtitle: 'jobTitle', groupBy: ['department'], sum: { key: 'monthlySalary', label: 'Monthly salary bill' }, fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('jobTitle', 'Job title'), f('department', 'Department', 'ref', { ref: 'departments' }),
      f('phone', 'Phone', 'phone'), f('email', 'Email', 'email'), f('startDate', 'Start date', 'date'), f('monthlySalary', 'Monthly salary', 'number')] },
    departments: { label: 'Department', plural: 'Departments', title: 'name', subtitle: 'head', fields: [
      f('name', 'Department name', 'text', { required: true }), f('head', 'Head of department')] },
    leave: { label: 'Leave request', plural: 'Leave requests', title: 'employeeName', subtitle: 'status', groupBy: ['status', 'kind'], fields: [
      f('employeeName', 'Employee', 'ref', { required: true, ref: 'employees' }), f('startDate', 'Start date', 'date', { required: true }), f('endDate', 'End date', 'date'),
      f('kind', 'Kind', 'select', { options: ['Annual', 'Sick', 'Casual', 'Other'] }), f('status', 'Status', 'select', { options: ['Pending', 'Approved', 'Declined'] })] },
    payruns: { label: 'Pay run', plural: 'Pay runs', title: 'period', subtitle: 'total', groupBy: ['status'], sum: { key: 'total', label: 'Total paid out' }, fields: [
      f('period', 'Period (e.g. March 2027)', 'text', { required: true }), f('payDate', 'Pay date', 'date'), f('total', 'Total paid', 'number'),
      f('status', 'Status', 'select', { options: ['Draft', 'Paid'] }), f('note', 'Note', 'longtext')] },
  },
  attendance: {
    people: { label: 'Person', plural: 'People', title: 'fullName', subtitle: 'group', groupBy: ['group'], fields: [
      f('fullName', 'Full name', 'text', { required: true }), f('group', 'Group or class')] },
    marks: { label: 'Attendance mark', plural: 'Attendance marks', title: 'personName', subtitle: 'date', groupBy: ['status', 'group'], fields: [
      f('personName', 'Person', 'ref', { required: true, ref: 'people' }), f('date', 'Date', 'date', { required: true }),
      f('status', 'Status', 'select', { options: ['Present', 'Absent', 'Late', 'Excused'], required: true }), f('group', 'Group, class or course')] },
    sessions: { label: 'Session', plural: 'Sessions', title: 'title', subtitle: 'date', sum: { key: 'present', label: 'Total present' }, fields: [
      f('title', 'Title', 'text', { required: true }), f('date', 'Date', 'date', { required: true }), f('present', 'Number present', 'number'),
      f('absent', 'Number absent', 'number'), f('note', 'Note', 'longtext')] },
  },
};

// Defaults used by every field type. Strings are capped so one record can never be huge.
const LIMITS = { text: 200, longtext: 2000, phone: 30, email: 200, select: 50 };

module.exports = { MODULE_ENTITIES, LIMITS };
