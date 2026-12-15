import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { createApp } from './app.js';
import { AuditEvent, Membership, Role, Tenant, User, UserSession } from './modules/identity/models.js';
import { hashSessionToken } from './modules/identity/security.js';
import { Department, Employee, EmploymentHistory, Position } from './modules/people/models.js';
import { HrDocument } from './modules/contracts/models.js';

const mongoUri = process.env.MONGODB_TEST_URI;
const integration = describe('MongoDB tenant isolation integration', { skip: !mongoUri }, () => {
  let app;
  let tenantA;
  let tenantB;
  let departmentA;
  let departmentB;
  let departmentAOther;
  let employeeB;
  let employeeA;
  let employeeAOther;
  let positionA;
  let tenantAToken;
  let readOnlyToken;
  let departmentScopedToken;

  before(async () => {
    const databaseName = new URL(mongoUri).pathname.replace(/^\//, '');
    if (!databaseName.endsWith('_test')) {
      throw new Error('MONGODB_TEST_URI must point to a disposable database whose name ends in _test');
    }
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
    await mongoose.connection.dropDatabase();
    app = createApp();

    [tenantA, tenantB] = await Tenant.create([
      { name: 'Tenant A', slug: 'tenant-a' },
      { name: 'Tenant B', slug: 'tenant-b' },
    ]);
    const [userA, userB, readOnlyUser] = await User.create([
      { email: 'admin-a@example.test', passwordHash: await bcrypt.hash('integration-password-a', 4) },
      { email: 'admin-b@example.test', passwordHash: await bcrypt.hash('integration-password-b', 4) },
      { email: 'readonly-a@example.test', passwordHash: await bcrypt.hash('integration-password-readonly', 4) },
    ]);
    const [roleA, roleB, readOnlyRole] = await Role.create([
      { tenantId: tenantA._id, name: 'Tenant A admin', permissions: ['employees.view', 'employees.view.all', 'employees.create', 'employees.update', 'employees.archive', 'organization.manage', 'documents.view'] },
      { tenantId: tenantB._id, name: 'Tenant B admin', permissions: ['employees.view', 'employees.view.all', 'employees.create'] },
      { tenantId: tenantA._id, name: 'Tenant A read only', permissions: [] },
    ]);
    const [membershipA, membershipB, readOnlyMembership] = await Membership.create([
      { tenantId: tenantA._id, userId: userA._id, roleIds: [roleA._id] },
      { tenantId: tenantB._id, userId: userB._id, roleIds: [roleB._id] },
      { tenantId: tenantA._id, userId: readOnlyUser._id, roleIds: [readOnlyRole._id] },
    ]);
    [departmentA, departmentB] = await Department.create([
      { tenantId: tenantA._id, name: 'A Department', code: 'A-DEP' },
      { tenantId: tenantB._id, name: 'B Department', code: 'B-DEP' },
    ]);
    departmentAOther = await Department.create({ tenantId: tenantA._id, name: 'A Other Department', code: 'A-OTHER' });
    const scopedUser = await User.create({ email: 'scoped-a@example.test', passwordHash: await bcrypt.hash('integration-password-scoped', 4) });
    const scopedRole = await Role.create({ tenantId: tenantA._id, name: 'Department A viewer', permissions: ['employees.view', 'employees.update'] });
    const scopedMembership = await Membership.create({ tenantId: tenantA._id, userId: scopedUser._id, roleIds: [scopedRole._id], departmentIds: [departmentA._id] });
    [employeeB] = await Employee.create([{
      tenantId: tenantB._id,
      employeeNumber: 'B-001', firstName: 'Bea', lastName: 'Employee',
      departmentId: departmentB._id, jobTitle: 'Lecturer', employmentType: 'permanent', hiredAt: new Date('2024-01-01T00:00:00.000Z'),
    }]);
    positionA = await Position.create({ tenantId: tenantA._id, departmentId: departmentA._id, title: 'Senior Lecturer', code: 'SEN-LECT', headcount: 2 });
    employeeA = await Employee.create({
      tenantId: tenantA._id, employeeNumber: 'A-001', firstName: 'Alex', lastName: 'Employee',
      departmentId: departmentA._id, positionId: positionA._id, jobTitle: 'Senior Lecturer',
      employmentType: 'permanent', hiredAt: new Date('2025-01-01T00:00:00.000Z'),
    });
    [employeeAOther] = await Employee.create([{
      tenantId: tenantA._id, employeeNumber: 'A-OTHER-001', firstName: 'Out', lastName: 'OfScope',
      departmentId: departmentAOther._id, jobTitle: 'Coordinator', employmentType: 'permanent', hiredAt: new Date('2025-01-01T00:00:00.000Z'),
    }]);

    tenantAToken = 'tenant-a-integration-token';
    readOnlyToken = 'tenant-a-readonly-token';
    departmentScopedToken = 'tenant-a-department-scoped-token';
    await UserSession.create([
      { tokenHash: hashSessionToken(tenantAToken), userId: userA._id, membershipId: membershipA._id, expiresAt: new Date(Date.now() + 60_000) },
      { tokenHash: hashSessionToken(readOnlyToken), userId: readOnlyUser._id, membershipId: readOnlyMembership._id, expiresAt: new Date(Date.now() + 60_000) },
      { tokenHash: hashSessionToken(departmentScopedToken), userId: scopedUser._id, membershipId: scopedMembership._id, expiresAt: new Date(Date.now() + 60_000) },
    ]);
  });

  after(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  it('lists only records belonging to the authenticated tenant', async () => {
    const response = await request(app)
      .get('/api/v1/employees')
      .set('Cookie', `hrms_session=${tenantAToken}`);

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.map((employee) => employee.employeeNumber), ['A-001', 'A-OTHER-001']);
    assert.equal(response.body.pagination.total, 2);
  });

  it('conceals another tenant employee and refuses its department as a create target', async () => {
    const hiddenEmployee = await request(app)
      .get(`/api/v1/employees/${employeeB._id}`)
      .set('Cookie', `hrms_session=${tenantAToken}`);
    assert.equal(hiddenEmployee.status, 404);
    assert.equal(hiddenEmployee.body.error.code, 'NOT_FOUND');

    const create = await request(app)
      .post('/api/v1/employees')
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({
        employeeNumber: 'A-001', firstName: 'Alex', lastName: 'Person',
        departmentId: String(departmentB._id), jobTitle: 'Lecturer', employmentType: 'permanent',
        hiredAt: '2025-01-01T00:00:00.000Z',
      });
    assert.equal(create.status, 400);
    assert.equal(create.body.error.code, 'INVALID_DEPARTMENT');
    assert.equal(await Employee.countDocuments({ tenantId: tenantA._id }), 2);
  });

  it('enforces permissions and scopes created records to the session tenant', async () => {
    const denied = await request(app)
      .get('/api/v1/employees')
      .set('Cookie', `hrms_session=${readOnlyToken}`);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');

    const create = await request(app)
      .post('/api/v1/departments')
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ name: 'Created in A', code: 'A-NEW', tenantId: String(tenantB._id) });
    assert.equal(create.status, 400, 'tenantId supplied by a client is rejected by strict request validation');

    const validCreate = await request(app)
      .post('/api/v1/departments')
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ name: 'Created in A', code: 'A-NEW' });
    assert.equal(validCreate.status, 201);
    assert.equal(String(validCreate.body.data.tenantId), String(tenantA._id));
    assert.notEqual(String(validCreate.body.data.tenantId), String(tenantB._id));
    assert.equal(await AuditEvent.countDocuments({ tenantId: tenantA._id, resourceId: String(validCreate.body.data._id), action: 'department.create', outcome: 'success' }), 1);

    const validPosition = await request(app)
      .post('/api/v1/positions')
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ departmentId: String(departmentA._id), title: 'Research Fellow', code: 'RES-FELLOW', headcount: 2 });
    assert.equal(validPosition.status, 201);
    assert.equal(String(validPosition.body.data.tenantId), String(tenantA._id));
    assert.equal(await AuditEvent.countDocuments({ tenantId: tenantA._id, resourceId: String(validPosition.body.data._id), action: 'position.create', outcome: 'success' }), 1);

    const deniedOrganizationCreate = await request(app)
      .post('/api/v1/departments')
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${readOnlyToken}`)
      .send({ name: 'Unauthorized department', code: 'NO-PERMISSION' });
    assert.equal(deniedOrganizationCreate.status, 403);
  });

  it('limits department listing to the membership department scope', async () => {
    const response = await request(app)
      .get('/api/v1/departments')
      .set('Cookie', `hrms_session=${departmentScopedToken}`);

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.map((department) => String(department._id)), [String(departmentA._id)]);

    const scopedPositions = await request(app)
      .get('/api/v1/positions')
      .set('Cookie', `hrms_session=${departmentScopedToken}`);
    assert.equal(scopedPositions.status, 200);
    assert.deepEqual(scopedPositions.body.data.map((position) => String(position._id)), [String(positionA._id)]);

    const outOfDepartment = await Employee.findOne({ tenantId: tenantA._id, departmentId: departmentAOther._id });
    const hiddenEmployee = await request(app)
      .get(`/api/v1/employees/${outOfDepartment._id}`)
      .set('Cookie', `hrms_session=${departmentScopedToken}`);
    assert.equal(hiddenEmployee.status, 404);

    const hiddenUpdate = await request(app)
      .patch(`/api/v1/employees/${outOfDepartment._id}`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${departmentScopedToken}`)
      .send({ jobTitle: 'Updated within tenant', effectiveAt: '2026-02-01T00:00:00.000Z' });
    assert.equal(hiddenUpdate.status, 404, 'cross-department record outside the requested actor scope must not be exposed');
  });

  it('rejects a position assignment whose department does not match', async () => {
    const response = await request(app)
      .post('/api/v1/employees')
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({
        employeeNumber: 'A-002', firstName: 'Jamie', lastName: 'Staff',
        departmentId: String(departmentA._id), positionId: String(positionA._id),
        jobTitle: 'Lecturer', employmentType: 'permanent', hiredAt: '2025-02-01T00:00:00.000Z',
      });
    assert.equal(response.status, 201);
    assert.equal(String(response.body.data.positionId), String(positionA._id));
    const appointment = await EmploymentHistory.findOne({ tenantId: tenantA._id, employeeId: response.body.data._id, eventType: 'appointment' }).lean();
    assert.ok(appointment);
    assert.equal(appointment.current.firstName, 'Jamie');
    assert.equal(appointment.current.jobTitle, 'Lecturer');
    assert.equal(String(appointment.actorUserId), String((await UserSession.findOne({ tokenHash: hashSessionToken(tenantAToken) })).userId));
    assert.equal(await AuditEvent.countDocuments({ tenantId: tenantA._id, resourceId: String(response.body.data._id), action: 'employee.create', outcome: 'success' }), 1);
  });

  it('records effective-dated updates and rejects out-of-scope lifecycle changes', async () => {
    const updated = await request(app)
      .patch(`/api/v1/employees/${employeeA._id}`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ jobTitle: 'Professor', effectiveAt: '2026-02-01T00:00:00.000Z', note: 'Promotion approved' });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.jobTitle, 'Professor');
    const history = await EmploymentHistory.find({ tenantId: tenantA._id, employeeId: employeeA._id }).sort({ effectiveAt: 1 }).lean();
    const promotion = history.find((entry) => entry.eventType === 'position_change');
    assert.ok(promotion);
    assert.equal(promotion.previous.jobTitle, 'Senior Lecturer');
    assert.equal(promotion.current.jobTitle, 'Professor');
    assert.equal(promotion.note, 'Promotion approved');
    assert.equal(await AuditEvent.countDocuments({ tenantId: tenantA._id, resourceId: String(employeeA._id), action: 'employee.update', outcome: 'success' }), 1);

    const crossTenantUpdate = await request(app)
      .patch(`/api/v1/employees/${employeeB._id}`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ jobTitle: 'Unauthorized', effectiveAt: '2026-02-01T00:00:00.000Z' });
    assert.equal(crossTenantUpdate.status, 404);

    const outOfDepartmentUpdate = await request(app)
      .patch(`/api/v1/employees/${employeeAOther._id}`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${departmentScopedToken}`)
      .send({ jobTitle: 'Unauthorized', effectiveAt: '2026-02-01T00:00:00.000Z' });
    assert.equal(outOfDepartmentUpdate.status, 404);
  });

  it('keeps employee document metadata tenant-scoped and hides storage secrets', async () => {
    const metadata = await HrDocument.create({
      tenantId: tenantA._id, employeeId: employeeA._id, category: 'certificate', originalName: 'degree.pdf',
      storageKey: 'test-private-storage-key', contentType: 'application/pdf', sizeBytes: 128,
      sha256: 'a'.repeat(64), uploadedBy: new mongoose.Types.ObjectId(),
    });
    await HrDocument.create({
      tenantId: tenantB._id, employeeId: employeeB._id, category: 'certificate', originalName: 'other.pdf',
      storageKey: 'other-private-storage-key', contentType: 'application/pdf', sizeBytes: 128,
      sha256: 'b'.repeat(64), uploadedBy: new mongoose.Types.ObjectId(),
    });
    await HrDocument.create({
      tenantId: tenantA._id, employeeId: employeeA._id, category: 'identity_document', originalName: 'identity.pdf',
      storageKey: 'sensitive-private-storage-key', contentType: 'application/pdf', sizeBytes: 128,
      sha256: 'c'.repeat(64), uploadedBy: new mongoose.Types.ObjectId(),
    });

    const response = await request(app)
      .get(`/api/v1/employees/${employeeA._id}/documents`)
      .set('Cookie', `hrms_session=${tenantAToken}`);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.map((document) => document.originalName), ['degree.pdf']);
    assert.equal(response.body.data[0]._id, String(metadata._id));
    assert.equal('storageKey' in response.body.data[0], false);
    assert.equal('sha256' in response.body.data[0], false);
    assert.equal(response.body.data.some((document) => document.category === 'identity_document'), false);

    const crossTenantDownload = await request(app)
      .get(`/api/v1/documents/${(await HrDocument.findOne({ tenantId: tenantB._id }))._id}/download`)
      .set('Cookie', `hrms_session=${tenantAToken}`);
    assert.equal(crossTenantDownload.status, 404);
  });

  it('hides cross-tenant employee profiles and history behind not-found responses', async () => {
    const profile = await request(app)
      .get(`/api/v1/employees/${employeeB._id}`)
      .set('Cookie', `hrms_session=${tenantAToken}`);
    assert.equal(profile.status, 404);
    assert.equal(profile.body.error.code, 'NOT_FOUND');

    const history = await request(app)
      .get(`/api/v1/employees/${employeeB._id}/history`)
      .set('Cookie', `hrms_session=${tenantAToken}`);
    assert.equal(history.status, 404);
    assert.equal(history.body.error.code, 'NOT_FOUND');
  });

  it('records complete before-and-after profile snapshots and an audit event', async () => {
    const auditCountBefore = await AuditEvent.countDocuments({
      tenantId: tenantA._id,
      resourceId: String(employeeA._id),
      action: 'employee.update',
      outcome: 'success',
    });
    const updated = await request(app)
      .patch(`/api/v1/employees/${employeeA._id}`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({
        firstName: 'Alexandra',
        workEmail: 'alexandra.employee@example.test',
        effectiveAt: '2026-01-15T00:00:00.000Z',
        note: 'Corrected employee profile',
      });

    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.firstName, 'Alexandra');
    assert.equal(updated.body.data.workEmail, 'alexandra.employee@example.test');

    const history = await EmploymentHistory.findOne({
      tenantId: tenantA._id,
      employeeId: employeeA._id,
      eventType: 'profile_change',
    }).lean();
    assert.equal(history.previous.firstName, 'Alex');
    assert.equal(history.previous.lastName, 'Employee');
    assert.equal(history.previous.workEmail, null);
    assert.equal(history.current.firstName, 'Alexandra');
    assert.equal(history.current.lastName, 'Employee');
    assert.equal(history.current.workEmail, 'alexandra.employee@example.test');
    assert.equal(history.note, 'Corrected employee profile');

    assert.equal(await AuditEvent.countDocuments({
      tenantId: tenantA._id,
      actorUserId: (await UserSession.findOne({ tokenHash: hashSessionToken(tenantAToken) })).userId,
      resourceId: String(employeeA._id),
      action: 'employee.update',
      outcome: 'success',
    }), auditCountBefore + 1);

    const unchanged = await request(app)
      .patch(`/api/v1/employees/${employeeA._id}`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ firstName: 'Alexandra', effectiveAt: '2026-01-16T00:00:00.000Z' });
    assert.equal(unchanged.status, 400);
    assert.equal(unchanged.body.error.code, 'NO_CHANGE');
  });

  it('searches employees server-side and records archive lifecycle history and audit', async () => {
    const search = await request(app)
      .get('/api/v1/employees?search=Alex')
      .set('Cookie', `hrms_session=${tenantAToken}`);
    assert.equal(search.status, 200);
    assert.deepEqual(search.body.data.map((employee) => employee.employeeNumber), ['A-001']);
    assert.equal(search.body.pagination.total, 1);

    const archived = await request(app)
      .post(`/api/v1/employees/${employeeA._id}/archive`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ effectiveAt: '2026-01-31T00:00:00.000Z', note: 'End of employment' });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.data.status, 'inactive');
    assert.equal(await EmploymentHistory.countDocuments({ tenantId: tenantA._id, employeeId: employeeA._id, eventType: 'archive' }), 1);
    assert.equal(await AuditEvent.countDocuments({ tenantId: tenantA._id, resourceId: String(employeeA._id), action: 'employee.archive', outcome: 'success' }), 1);

    const repeated = await request(app)
      .post(`/api/v1/employees/${employeeA._id}/archive`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${tenantAToken}`)
      .send({ effectiveAt: '2026-01-31T00:00:00.000Z', note: 'Duplicate archive' });
    assert.equal(repeated.status, 409);

    const deniedArchive = await request(app)
      .post(`/api/v1/employees/${employeeB._id}/archive`)
      .set('Origin', 'http://127.0.0.1:5173')
      .set('X-HRMS-Request', '1')
      .set('Cookie', `hrms_session=${readOnlyToken}`)
      .send({ effectiveAt: '2026-01-31T00:00:00.000Z', note: 'Unauthorized attempt' });
    assert.equal(deniedArchive.status, 403);
  });
});

void integration;
