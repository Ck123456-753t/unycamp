import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../identity/auth.js';
import { AuditEvent } from '../identity/models.js';
import { Department, Employee, EmploymentHistory, Position } from './models.js';
import mongoose from 'mongoose';

const departmentInput = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/),
  parentId: z.string().regex(/^[a-f\d]{24}$/i).nullable().optional(),
}).strict();

const positionInput = z.object({
  departmentId: z.string().regex(/^[a-f\d]{24}$/i),
  title: z.string().trim().min(1).max(160),
  code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  description: z.string().trim().max(1000).optional(),
  headcount: z.number().int().min(1).max(10000).default(1),
}).strict();

const employeeInput = z.object({
  employeeNumber: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  workEmail: z.string().email().max(254).optional(),
  departmentId: z.string().regex(/^[a-f\d]{24}$/i),
  positionId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  jobTitle: z.string().trim().min(1).max(160),
  employmentType: z.enum(['permanent', 'fixed_term', 'temporary', 'part_time', 'consultancy']),
  hiredAt: z.string().datetime(),
}).strict();

const pagination = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) });
const archiveInput = z.object({ effectiveAt: z.string().datetime(), note: z.string().trim().min(1).max(1000) }).strict();
const employeeUpdate = z.object({
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
  workEmail: z.string().email().max(254).nullable().optional(),
  departmentId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  positionId: z.string().regex(/^[a-f\d]{24}$/i).nullable().optional(),
  jobTitle: z.string().trim().min(1).max(160).optional(),
  employmentType: z.enum(['permanent', 'fixed_term', 'temporary', 'part_time', 'consultancy']).optional(),
  effectiveAt: z.string().datetime(),
  note: z.string().trim().max(1000).optional(),
}).strict().refine((data) => Object.keys(data).some((key) => !['effectiveAt', 'note'].includes(key)), { message: 'At least one employee change is required' });

function canAccessDepartment(auth, departmentId) {
  return auth.permissions.has('employees.view.all') || auth.permissions.has('*') || auth.departmentIds.includes(String(departmentId));
}

function badInput(response, message = 'Invalid request data') {
  return response.status(400).json({ error: { code: 'VALIDATION_ERROR', message } });
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const peopleRouter = Router();

peopleRouter.get('/positions', requireAuth, requirePermission('employees.view'), async (request, response, next) => {
  try {
    const page = pagination.safeParse(request.query);
    if (!page.success) return badInput(response, 'Invalid pagination');
    const filter = { tenantId: request.auth.tenantId };
    if (request.query.departmentId !== undefined) {
      if (typeof request.query.departmentId !== 'string' || !/^[a-f\d]{24}$/i.test(request.query.departmentId)) return badInput(response, 'Invalid department filter');
      filter.departmentId = request.query.departmentId;
    }
    if (!request.auth.permissions.has('employees.view.all') && !request.auth.permissions.has('*')) {
      if (filter.departmentId && !request.auth.departmentIds.includes(String(filter.departmentId))) return response.json({ data: [], pagination: { ...page.data, total: 0 } });
      filter.departmentId = filter.departmentId ?? { $in: request.auth.departmentIds };
    }
    const [data, total] = await Promise.all([
      Position.find(filter).sort({ title: 1 }).skip((page.data.page - 1) * page.data.limit).limit(page.data.limit).lean(),
      Position.countDocuments(filter),
    ]);
    return response.json({ data, pagination: { ...page.data, total } });
  } catch (error) { return next(error); }
});

peopleRouter.post('/positions', requireAuth, requirePermission('organization.manage'), async (request, response, next) => {
  const parsed = positionInput.safeParse(request.body);
  if (!parsed.success) return badInput(response);
  try {
    const department = await Department.findOne({ _id: parsed.data.departmentId, tenantId: request.auth.tenantId, status: 'active' }).select('_id');
    if (!department) return response.status(400).json({ error: { code: 'INVALID_DEPARTMENT', message: 'Department is unavailable' } });
    if (!canAccessDepartment(request.auth, parsed.data.departmentId)) return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'Department access is restricted' } });
    const mongoSession = await mongoose.startSession();
    let position;
    try {
      await mongoSession.withTransaction(async () => {
        [position] = await Position.create([{ ...parsed.data, tenantId: request.auth.tenantId }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'position.create', resourceType: 'position', resourceId: String(position._id), outcome: 'success' }], { session: mongoSession });
      });
    } finally { await mongoSession.endSession(); }
    return response.status(201).json({ data: position });
  } catch (error) { return next(error); }
});

peopleRouter.get('/departments', requireAuth, requirePermission('employees.view'), async (request, response, next) => {
  try {
    const page = pagination.safeParse(request.query);
    if (!page.success) return badInput(response, 'Invalid pagination');
    const filter = { tenantId: request.auth.tenantId };
    if (!request.auth.permissions.has('employees.view.all') && !request.auth.permissions.has('*')) {
      filter._id = { $in: request.auth.departmentIds };
    }
    const [items, total] = await Promise.all([
      Department.find(filter).sort({ name: 1 }).skip((page.data.page - 1) * page.data.limit).limit(page.data.limit).lean(),
      Department.countDocuments(filter),
    ]);
    return response.json({ data: items, pagination: { page: page.data.page, limit: page.data.limit, total } });
  } catch (error) { return next(error); }
});

peopleRouter.post('/departments', requireAuth, requirePermission('organization.manage'), async (request, response, next) => {
  const parsed = departmentInput.safeParse(request.body);
  if (!parsed.success) return badInput(response);
  try {
    const { parentId, ...fields } = parsed.data;
    if (parentId) {
      const parent = await Department.findOne({ _id: parentId, tenantId: request.auth.tenantId, status: 'active' }).select('_id');
      if (!parent) return response.status(400).json({ error: { code: 'INVALID_PARENT', message: 'Parent department is unavailable' } });
    }
    const mongoSession = await mongoose.startSession();
    let department;
    try {
      await mongoSession.withTransaction(async () => {
        [department] = await Department.create([{ ...fields, parentId: parentId ?? null, tenantId: request.auth.tenantId }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'department.create', resourceType: 'department', resourceId: String(department._id), outcome: 'success' }], { session: mongoSession });
      });
    } finally { await mongoSession.endSession(); }
    return response.status(201).json({ data: department });
  } catch (error) { return next(error); }
});

peopleRouter.get('/employees', requireAuth, requirePermission('employees.view'), async (request, response, next) => {
  const page = pagination.safeParse(request.query);
  if (!page.success) return badInput(response, 'Invalid pagination');
  try {
    const filter = { tenantId: request.auth.tenantId };
    if (request.query.departmentId !== undefined) {
      if (typeof request.query.departmentId !== 'string' || !/^[a-f\d]{24}$/i.test(request.query.departmentId)) return badInput(response, 'Invalid department filter');
      filter.departmentId = request.query.departmentId;
    }
    if (request.query.search !== undefined) {
      if (typeof request.query.search !== 'string' || request.query.search.length > 100) return badInput(response, 'Invalid search query');
      const search = request.query.search.trim();
      if (search) {
        const escaped = escapeRegex(search);
        filter.$or = ['employeeNumber', 'firstName', 'lastName', 'workEmail', 'jobTitle'].map((field) => ({ [field]: { $regex: escaped, $options: 'i' } }));
      }
    }
    if (!request.auth.permissions.has('employees.view.all') && !request.auth.permissions.has('*')) {
      if (!request.auth.departmentIds.length) return response.json({ data: [], pagination: { page: page.data.page, limit: page.data.limit, total: 0 } });
      if (filter.departmentId && !request.auth.departmentIds.includes(String(filter.departmentId))) {
        return response.json({ data: [], pagination: { page: page.data.page, limit: page.data.limit, total: 0 } });
      }
      filter.departmentId = filter.departmentId ?? { $in: request.auth.departmentIds };
    }
    const [items, total] = await Promise.all([
      Employee.find(filter).select('employeeNumber firstName lastName workEmail departmentId positionId jobTitle employmentType status hiredAt').sort({ lastName: 1, firstName: 1 }).skip((page.data.page - 1) * page.data.limit).limit(page.data.limit).lean(),
      Employee.countDocuments(filter),
    ]);
    return response.json({ data: items, pagination: { page: page.data.page, limit: page.data.limit, total } });
  } catch (error) { return next(error); }
});

peopleRouter.post('/employees', requireAuth, requirePermission('employees.create'), async (request, response, next) => {
  const parsed = employeeInput.safeParse(request.body);
  if (!parsed.success) return badInput(response);
  try {
    const department = await Department.findOne({ _id: parsed.data.departmentId, tenantId: request.auth.tenantId, status: 'active' }).select('_id');
    if (!department) return response.status(400).json({ error: { code: 'INVALID_DEPARTMENT', message: 'Department is unavailable' } });
    if (!request.auth.permissions.has('employees.view.all') && !request.auth.permissions.has('*') && !request.auth.departmentIds.includes(parsed.data.departmentId)) {
      return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'Department access is restricted' } });
    }
    if (parsed.data.positionId) {
      const position = await Position.findOne({ _id: parsed.data.positionId, departmentId: parsed.data.departmentId, tenantId: request.auth.tenantId, status: 'active' }).select('_id');
      if (!position) return response.status(400).json({ error: { code: 'INVALID_POSITION', message: 'Position is unavailable in the selected department' } });
    }
    const mongoSession = await mongoose.startSession();
    let employee;
    try {
      await mongoSession.withTransaction(async () => {
        [employee] = await Employee.create([{ ...parsed.data, tenantId: request.auth.tenantId, hiredAt: new Date(parsed.data.hiredAt) }], { session: mongoSession });
        await EmploymentHistory.create([{
          tenantId: request.auth.tenantId,
          employeeId: employee._id,
          eventType: 'appointment',
          effectiveAt: employee.hiredAt,
          actorUserId: request.auth.userId,
          current: {
            employeeNumber: employee.employeeNumber,
            firstName: employee.firstName,
            lastName: employee.lastName,
            workEmail: employee.workEmail ?? null,
            departmentId: String(employee.departmentId),
            positionId: employee.positionId ? String(employee.positionId) : null,
            jobTitle: employee.jobTitle,
            employmentType: employee.employmentType,
            status: employee.status,
          },
        }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'employee.create', resourceType: 'employee', resourceId: String(employee._id), outcome: 'success' }], { session: mongoSession });
      });
    } finally { await mongoSession.endSession(); }
    return response.status(201).json({ data: employee });
  } catch (error) { return next(error); }
});

peopleRouter.get('/employees/:employeeId', requireAuth, requirePermission('employees.view'), async (request, response, next) => {
  if (!/^[a-f\d]{24}$/i.test(request.params.employeeId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
  try {
    const employee = await Employee.findOne({ _id: request.params.employeeId, tenantId: request.auth.tenantId }).select('employeeNumber firstName lastName workEmail departmentId positionId jobTitle employmentType status hiredAt').populate('positionId', 'title code').lean();
    if (!employee || !canAccessDepartment(request.auth, employee.departmentId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
    return response.json({ data: employee });
  } catch (error) { return next(error); }
});

peopleRouter.get('/employees/:employeeId/history', requireAuth, requirePermission('employees.view'), async (request, response, next) => {
  if (!/^[a-f\d]{24}$/i.test(request.params.employeeId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
  try {
    const employee = await Employee.findOne({ _id: request.params.employeeId, tenantId: request.auth.tenantId }).select('_id departmentId').lean();
    if (!employee || !canAccessDepartment(request.auth, employee.departmentId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
    const history = await EmploymentHistory.find({ tenantId: request.auth.tenantId, employeeId: employee._id }).sort({ effectiveAt: -1, createdAt: -1 }).lean();
    return response.json({ data: history });
  } catch (error) { return next(error); }
});

peopleRouter.patch('/employees/:employeeId', requireAuth, requirePermission('employees.update'), async (request, response, next) => {
  const parsed = employeeUpdate.safeParse(request.body);
  if (!parsed.success) return badInput(response);
  if (!/^[a-f\d]{24}$/i.test(request.params.employeeId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
  const { effectiveAt, note, ...changes } = parsed.data;
  try {
    const mongoSession = await mongoose.startSession();
    let updated;
    try {
      await mongoSession.withTransaction(async () => {
        const employee = await Employee.findOne({ _id: request.params.employeeId, tenantId: request.auth.tenantId }).session(mongoSession);
        if (!employee || !canAccessDepartment(request.auth, employee.departmentId)) return;
        if (changes.departmentId) {
          const newDepartment = await Department.findOne({ _id: changes.departmentId, tenantId: request.auth.tenantId, status: 'active' }).select('_id').session(mongoSession);
          if (!newDepartment) throw Object.assign(new Error('Department is unavailable'), { code: 'INVALID_DEPARTMENT' });
          if (!request.auth.permissions.has('employees.view.all') && !request.auth.permissions.has('*') && !request.auth.departmentIds.includes(changes.departmentId)) {
            throw Object.assign(new Error('Department access is restricted'), { code: 'FORBIDDEN' });
          }
        }
        if (changes.positionId) {
          const departmentId = changes.departmentId ?? employee.departmentId;
          const position = await Position.findOne({ _id: changes.positionId, departmentId, tenantId: request.auth.tenantId, status: 'active' }).select('_id').session(mongoSession);
          if (!position) throw Object.assign(new Error('Position is unavailable in the selected department'), { code: 'INVALID_POSITION' });
        } else if (changes.departmentId && employee.positionId && !Object.hasOwn(changes, 'positionId')) {
          const position = await Position.findOne({ _id: employee.positionId, departmentId: changes.departmentId, tenantId: request.auth.tenantId, status: 'active' }).select('_id').session(mongoSession);
          if (!position) throw Object.assign(new Error('Select a position in the new department or clear the current position'), { code: 'INVALID_POSITION' });
        }
        const previous = {
          employeeNumber: employee.employeeNumber,
          firstName: employee.firstName,
          lastName: employee.lastName,
          workEmail: employee.workEmail ?? null,
          departmentId: String(employee.departmentId),
          positionId: employee.positionId ? String(employee.positionId) : null,
          jobTitle: employee.jobTitle,
          employmentType: employee.employmentType,
          status: employee.status,
        };
        Object.assign(employee, changes);
        const current = {
          employeeNumber: employee.employeeNumber,
          firstName: employee.firstName,
          lastName: employee.lastName,
          workEmail: employee.workEmail ?? null,
          departmentId: String(employee.departmentId),
          positionId: employee.positionId ? String(employee.positionId) : null,
          jobTitle: employee.jobTitle,
          employmentType: employee.employmentType,
          status: employee.status,
        };
        const changed = Object.keys(changes).filter((key) => JSON.stringify(previous[key] ?? null) !== JSON.stringify(current[key] ?? null));
        if (changed.length === 0) throw Object.assign(new Error('No employee fields changed'), { code: 'NO_CHANGE' });
        await employee.save({ session: mongoSession });
        const eventType = changed.includes('departmentId') ? 'transfer' : changed.includes('positionId') || changed.includes('jobTitle') ? 'position_change' : changed.includes('employmentType') ? 'employment_type_change' : changed.includes('status') ? 'status_change' : 'profile_change';
        await EmploymentHistory.create([{ tenantId: request.auth.tenantId, employeeId: employee._id, eventType, effectiveAt: new Date(effectiveAt), actorUserId: request.auth.userId, previous, current, note }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'employee.update', resourceType: 'employee', resourceId: String(employee._id), outcome: 'success' }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'employee.history.record', resourceType: 'employment_history', resourceId: String(employee._id), outcome: 'success', metadata: { eventType, effectiveAt, note } }], { session: mongoSession });
        updated = employee;
      });
    } finally { await mongoSession.endSession(); }
    if (!updated) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
    return response.json({ data: updated });
  } catch (error) {
    if (error.code === 'NO_CHANGE') return response.status(400).json({ error: { code: error.code, message: error.message } });
    if (error.code === 'FORBIDDEN') return response.status(403).json({ error: { code: 'FORBIDDEN', message: error.message } });
    if (error.code === 'INVALID_DEPARTMENT') return response.status(400).json({ error: { code: error.code, message: error.message } });
    if (error.code === 'INVALID_POSITION') return response.status(400).json({ error: { code: error.code, message: error.message } });
    return next(error);
  }
});

peopleRouter.post('/employees/:employeeId/archive', requireAuth, requirePermission('employees.archive'), async (request, response, next) => {
  const parsed = archiveInput.safeParse(request.body);
  if (!parsed.success) return badInput(response, 'Archive requires an effective date and reason');
  if (!/^[a-f\d]{24}$/i.test(request.params.employeeId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
  try {
    const mongoSession = await mongoose.startSession();
    let archived;
    try {
      await mongoSession.withTransaction(async () => {
        const employee = await Employee.findOne({ _id: request.params.employeeId, tenantId: request.auth.tenantId }).session(mongoSession);
        if (!employee || !canAccessDepartment(request.auth, employee.departmentId)) return;
        if (employee.status === 'inactive') throw Object.assign(new Error('Employee is already archived'), { code: 'ALREADY_ARCHIVED' });
        const previous = { employeeNumber: employee.employeeNumber, firstName: employee.firstName, lastName: employee.lastName, workEmail: employee.workEmail ?? null, departmentId: String(employee.departmentId), positionId: employee.positionId ? String(employee.positionId) : null, jobTitle: employee.jobTitle, employmentType: employee.employmentType, status: employee.status };
        employee.status = 'inactive';
        await employee.save({ session: mongoSession });
        const current = { ...previous, status: 'inactive' };
        await EmploymentHistory.create([{ tenantId: request.auth.tenantId, employeeId: employee._id, eventType: 'archive', effectiveAt: new Date(parsed.data.effectiveAt), actorUserId: request.auth.userId, previous, current, note: parsed.data.note }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'employee.archive', resourceType: 'employee', resourceId: String(employee._id), outcome: 'success', metadata: { effectiveAt: parsed.data.effectiveAt, note: parsed.data.note } }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'employee.history.record', resourceType: 'employment_history', resourceId: String(employee._id), outcome: 'success', metadata: { eventType: 'archive', effectiveAt: parsed.data.effectiveAt, note: parsed.data.note } }], { session: mongoSession });
        archived = employee;
      });
    } finally { await mongoSession.endSession(); }
    if (!archived) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Employee not found' } });
    return response.json({ data: archived });
  } catch (error) {
    if (error.code === 'ALREADY_ARCHIVED') return response.status(409).json({ error: { code: error.code, message: error.message } });
    return next(error);
  }
});