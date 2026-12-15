import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../identity/auth.js';
import { AuditEvent } from '../identity/models.js';
import { Department } from '../people/models.js';
import { Application, Candidate, Onboarding, Vacancy } from './models.js';
import { canTransitionApplication, DEFAULT_ONBOARDING_TASKS } from './workflow.js';

export const recruitmentRouter = Router();

const id = z.string().regex(/^[a-f\d]{24}$/i);
const pageSchema = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) });
const vacancySchema = z.object({
  departmentId: id,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(12000),
  employmentType: z.enum(['permanent', 'fixed_term', 'temporary', 'part_time', 'consultancy']),
  closesAt: z.string().datetime().optional(),
}).strict();
const candidateSchema = z.object({
  vacancyId: id,
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().email().max(254),
  phone: z.string().trim().max(40).optional(),
}).strict();
const transitionSchema = z.object({ stage: z.enum(['screening', 'shortlisted', 'interview', 'offer', 'offer_accepted', 'rejected', 'withdrawn']), notes: z.string().trim().max(4000).optional() }).strict();
const onboardingTaskSchema = z.object({ completed: z.boolean() }).strict();

function invalid(response, message = 'Invalid request data') {
  return response.status(400).json({ error: { code: 'VALIDATION_ERROR', message } });
}

function isObjectId(value) { return /^[a-f\d]{24}$/i.test(value); }

async function scopeDepartment(auth, departmentId) {
  if (!isObjectId(String(departmentId))) return false;
  if (!auth.permissions.has('recruitment.manage.all') && !auth.permissions.has('*') && !auth.departmentIds.includes(String(departmentId))) return false;
  return Boolean(await Department.exists({ _id: departmentId, tenantId: auth.tenantId, status: 'active' }));
}

recruitmentRouter.get('/vacancies', requireAuth, requirePermission('recruitment.review'), async (request, response, next) => {
  const page = pageSchema.safeParse(request.query);
  if (!page.success) return invalid(response, 'Invalid pagination');
  try {
    const filter = { tenantId: request.auth.tenantId };
    if (!request.auth.permissions.has('recruitment.manage.all') && !request.auth.permissions.has('*')) {
      if (!request.auth.departmentIds.length) return response.json({ data: [], pagination: { ...page.data, total: 0 } });
      filter.departmentId = { $in: request.auth.departmentIds };
    }
    const [data, total] = await Promise.all([
      Vacancy.find(filter).sort({ createdAt: -1 }).skip((page.data.page - 1) * page.data.limit).limit(page.data.limit).lean(),
      Vacancy.countDocuments(filter),
    ]);
    return response.json({ data, pagination: { ...page.data, total } });
  } catch (error) { return next(error); }
});

recruitmentRouter.post('/vacancies', requireAuth, requirePermission('recruitment.manage'), async (request, response, next) => {
  const parsed = vacancySchema.safeParse(request.body);
  if (!parsed.success) return invalid(response);
  try {
    if (!await scopeDepartment(request.auth, parsed.data.departmentId)) return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'Department access is restricted or unavailable' } });
    const mongoSession = await mongoose.startSession();
    let vacancy;
    try {
      await mongoSession.withTransaction(async () => {
        [vacancy] = await Vacancy.create([{
          ...parsed.data,
          closesAt: parsed.data.closesAt ? new Date(parsed.data.closesAt) : undefined,
          tenantId: request.auth.tenantId,
          createdBy: request.auth.userId,
        }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'recruitment.vacancy.create', resourceType: 'vacancy', resourceId: String(vacancy._id), outcome: 'success' }], { session: mongoSession });
      });
    } finally { await mongoSession.endSession(); }
    return response.status(201).json({ data: vacancy });
  } catch (error) { return next(error); }
});

recruitmentRouter.get('/departments', requireAuth, requirePermission('recruitment.review'), async (request, response, next) => {
  const page = pageSchema.safeParse(request.query);
  if (!page.success) return invalid(response, 'Invalid pagination');
  try {
    const filter = { tenantId: request.auth.tenantId, status: 'active' };
    if (!request.auth.permissions.has('recruitment.manage.all') && !request.auth.permissions.has('*')) {
      if (!request.auth.departmentIds.length) return response.json({ data: [], pagination: { ...page.data, total: 0 } });
      filter._id = { $in: request.auth.departmentIds };
    }
    const [data, total] = await Promise.all([
      Department.find(filter).sort({ name: 1 }).skip((page.data.page - 1) * page.data.limit).limit(page.data.limit).select('name code').lean(),
      Department.countDocuments(filter),
    ]);
    return response.json({ data, pagination: { ...page.data, total } });
  } catch (error) { return next(error); }
});

recruitmentRouter.patch('/vacancies/:vacancyId/publish', requireAuth, requirePermission('recruitment.manage'), async (request, response, next) => {
  if (!isObjectId(request.params.vacancyId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Vacancy not found' } });
  try {
    const mongoSession = await mongoose.startSession();
    let vacancy;
    let problem;
    try {
      await mongoSession.withTransaction(async () => {
        vacancy = await Vacancy.findOne({ _id: request.params.vacancyId, tenantId: request.auth.tenantId }).session(mongoSession);
        if (!vacancy || !await scopeDepartment(request.auth, vacancy.departmentId)) { vacancy = null; return; }
        if (vacancy.status !== 'draft') { problem = { status: 409, code: 'INVALID_STATE', message: 'Only draft vacancies can be published' }; return; }
        if (vacancy.closesAt && vacancy.closesAt <= new Date()) { problem = { status: 400, code: 'VACANCY_EXPIRED', message: 'Closing date must be in the future' }; return; }
        vacancy.status = 'open';
        vacancy.publishedAt = new Date();
        await vacancy.save({ session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'recruitment.vacancy.publish', resourceType: 'vacancy', resourceId: String(vacancy._id), outcome: 'success' }], { session: mongoSession });
      });
    } finally { await mongoSession.endSession(); }
    if (problem) return response.status(problem.status).json({ error: { code: problem.code, message: problem.message } });
    if (!vacancy || !await scopeDepartment(request.auth, vacancy.departmentId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Vacancy not found' } });
    return response.json({ data: vacancy });
  } catch (error) { return next(error); }
});

recruitmentRouter.post('/applications', requireAuth, requirePermission('recruitment.manage'), async (request, response, next) => {
  const parsed = candidateSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response);
  try {
    const vacancy = await Vacancy.findOne({ _id: parsed.data.vacancyId, tenantId: request.auth.tenantId, status: 'open' }).select('_id departmentId closesAt');
    if (!vacancy || (vacancy.closesAt && vacancy.closesAt <= new Date()) || !await scopeDepartment(request.auth, vacancy.departmentId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Open vacancy not found' } });
    const mongoSession = await mongoose.startSession();
    let application;
    let candidate;
    try {
      await mongoSession.withTransaction(async () => {
        candidate = await Candidate.findOneAndUpdate(
          { tenantId: request.auth.tenantId, email: parsed.data.email.toLowerCase().trim() },
          { $setOnInsert: { tenantId: request.auth.tenantId, email: parsed.data.email, firstName: parsed.data.firstName, lastName: parsed.data.lastName, phone: parsed.data.phone, createdBy: request.auth.userId } },
          { upsert: true, new: true, session: mongoSession, setDefaultsOnInsert: true },
        );
        const submittedAt = new Date();
        [application] = await Application.create([{
          tenantId: request.auth.tenantId,
          vacancyId: vacancy._id,
          candidateId: candidate._id,
          stage: 'submitted',
          stageChangedBy: request.auth.userId,
          submittedAt,
          stageChangedAt: submittedAt,
          stageHistory: [{ stage: 'submitted', changedAt: submittedAt, changedBy: request.auth.userId }],
        }], { session: mongoSession });
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'recruitment.application.create', resourceType: 'application', resourceId: String(application._id), outcome: 'success' }], { session: mongoSession });
      });
    } finally { await mongoSession.endSession(); }
    return response.status(201).json({ data: { application, candidate: { id: String(candidate._id), firstName: candidate.firstName, lastName: candidate.lastName, email: candidate.email } } });
  } catch (error) {
    if (error?.code === 11000) return response.status(409).json({ error: { code: 'APPLICATION_EXISTS', message: 'This candidate already has an application for the vacancy' } });
    return next(error);
  }
});

recruitmentRouter.get('/applications', requireAuth, requirePermission('recruitment.review'), async (request, response, next) => {
  const page = pageSchema.safeParse(request.query);
  if (!page.success) return invalid(response, 'Invalid pagination');
  try {
    const filter = { tenantId: request.auth.tenantId };
    if (!request.auth.permissions.has('recruitment.manage.all') && !request.auth.permissions.has('*') && !request.auth.departmentIds.length) {
      return response.json({ data: [], pagination: { ...page.data, total: 0 } });
    }
    if (request.query.stage !== undefined) {
      if (!['submitted', 'screening', 'shortlisted', 'interview', 'offer', 'offer_accepted', 'rejected', 'withdrawn'].includes(String(request.query.stage))) return invalid(response, 'Invalid application stage');
      filter.stage = request.query.stage;
    }
    const vacancyIds = await Vacancy.find({ tenantId: request.auth.tenantId, ...(request.auth.permissions.has('recruitment.manage.all') || request.auth.permissions.has('*') ? {} : { departmentId: { $in: request.auth.departmentIds } }) }).distinct('_id');
    filter.vacancyId = { $in: vacancyIds };
    const [data, total] = await Promise.all([
      Application.find(filter).populate('candidateId', 'firstName lastName email').populate('vacancyId', 'title departmentId').sort({ submittedAt: -1 }).skip((page.data.page - 1) * page.data.limit).limit(page.data.limit).lean(),
      Application.countDocuments(filter),
    ]);
    return response.json({ data, pagination: { ...page.data, total } });
  } catch (error) { return next(error); }
});

recruitmentRouter.patch('/applications/:applicationId/stage', requireAuth, requirePermission('recruitment.review'), async (request, response, next) => {
  const parsed = transitionSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response);
  if (!isObjectId(request.params.applicationId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Application not found' } });
  try {
    const mongoSession = await mongoose.startSession();
    let application;
    let onboarding;
    let problem;
    try {
      await mongoSession.withTransaction(async () => {
        application = await Application.findOne({ _id: request.params.applicationId, tenantId: request.auth.tenantId }).session(mongoSession);
        if (!application) return;
        const vacancy = await Vacancy.findOne({ _id: application.vacancyId, tenantId: request.auth.tenantId }).session(mongoSession);
        if (!vacancy || !await scopeDepartment(request.auth, vacancy.departmentId)) { application = null; return; }
        if (!canTransitionApplication(application.stage, parsed.data.stage)) { problem = { status: 409, code: 'INVALID_TRANSITION', message: `Cannot move application from ${application.stage} to ${parsed.data.stage}` }; return; }
        application.stage = parsed.data.stage;
        application.stageChangedAt = new Date();
        application.stageChangedBy = request.auth.userId;
        if (parsed.data.notes !== undefined) application.notes = parsed.data.notes;
        application.stageHistory.push({
          stage: parsed.data.stage,
          changedAt: application.stageChangedAt,
          changedBy: request.auth.userId,
          note: parsed.data.notes,
        });
        await application.save({ session: mongoSession });
        if (application.stage === 'offer_accepted') {
          [onboarding] = await Onboarding.create([{ tenantId: request.auth.tenantId, applicationId: application._id, candidateId: application.candidateId, vacancyId: application.vacancyId, createdBy: request.auth.userId, tasks: DEFAULT_ONBOARDING_TASKS.map((task) => ({ ...task })) }], { session: mongoSession });
        }
        await AuditEvent.create([{ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'recruitment.application.stage_change', resourceType: 'application', resourceId: String(application._id), outcome: 'success', metadata: { stage: application.stage } }], { session: mongoSession });
      });
    } finally { await mongoSession.endSession(); }
    if (problem) return response.status(problem.status).json({ error: { code: problem.code, message: problem.message } });
    if (!application) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Application not found' } });
    return response.json({ data: { application, onboarding: onboarding ?? null } });
  } catch (error) { return next(error); }
});

recruitmentRouter.get('/onboarding', requireAuth, requirePermission('recruitment.review'), async (request, response, next) => {
  try {
    const vacancyIds = await Vacancy.find({ tenantId: request.auth.tenantId, ...(request.auth.permissions.has('recruitment.manage.all') || request.auth.permissions.has('*') ? {} : { departmentId: { $in: request.auth.departmentIds } }) }).distinct('_id');
    const records = await Onboarding.find({ tenantId: request.auth.tenantId, vacancyId: { $in: vacancyIds } }).populate('candidateId', 'firstName lastName email').populate('vacancyId', 'title').sort({ createdAt: -1 }).lean();
    return response.json({ data: records });
  } catch (error) { return next(error); }
});

recruitmentRouter.patch('/onboarding/:onboardingId/tasks/:taskKey', requireAuth, requirePermission('recruitment.manage'), async (request, response, next) => {
  const parsed = onboardingTaskSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response);
  if (!isObjectId(request.params.onboardingId) || !/^[a-z0-9_-]{2,64}$/.test(request.params.taskKey)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Onboarding task not found' } });
  try {
    const record = await Onboarding.findOne({ _id: request.params.onboardingId, tenantId: request.auth.tenantId });
    if (!record) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Onboarding task not found' } });
    const vacancy = await Vacancy.findOne({ _id: record.vacancyId, tenantId: request.auth.tenantId }).select('departmentId');
    if (!vacancy || !await scopeDepartment(request.auth, vacancy.departmentId)) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Onboarding task not found' } });
    const task = record.tasks.find((entry) => entry.key === request.params.taskKey);
    if (!task) return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Onboarding task not found' } });
    task.completedAt = parsed.data.completed ? new Date() : undefined;
    task.completedBy = parsed.data.completed ? request.auth.userId : undefined;
    record.status = record.tasks.every((entry) => entry.completedAt) ? 'completed' : record.tasks.some((entry) => entry.completedAt) ? 'in_progress' : 'pending';
    await record.save();
    await AuditEvent.create({ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'onboarding.task.update', resourceType: 'onboarding', resourceId: String(record._id), outcome: 'success', metadata: { taskKey: task.key, completed: parsed.data.completed } });
    return response.json({ data: record });
  } catch (error) { return next(error); }
});