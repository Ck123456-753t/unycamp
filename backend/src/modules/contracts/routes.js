import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../identity/auth.js';
import { AuditEvent } from '../identity/models.js';
import { Employee, Department } from '../people/models.js';
import { Contract, HrDocument } from './models.js';
import { createStorageKey, readPrivateFile, removePrivateFile, writePrivateFile } from './storage.js';

export const contractsRouter = Router();
const objectId = /^[a-f\d]{24}$/i;
const allowedMimeTypes = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const uploader = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 3 },
  fileFilter(_request, file, callback) {
    callback(null, allowedMimeTypes.has(file.mimetype));
  },
});

const contractSchema = z.object({
  employeeId: z.string().regex(objectId),
  contractNumber: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  employmentType: z.enum(['permanent', 'fixed_term', 'temporary', 'part_time', 'consultancy']),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime().optional(),
  documentId: z.string().regex(objectId).optional(),
}).strict().refine((data) => !data.endsAt || new Date(data.endsAt) > new Date(data.startsAt), { message: 'Contract end date must follow start date' });

const documentSchema = z.object({
  category: z.enum(['contract', 'appointment_letter', 'certificate', 'identity_document', 'promotion_letter', 'other']),
  expiresAt: z.string().datetime().optional(),
}).strict();

function notFound(response) {
  return response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Record not found' } });
}

function magicMime(buffer) {
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

async function accessibleEmployee(auth, employeeId) {
  if (!objectId.test(employeeId)) return null;
  const employee = await Employee.findOne({ _id: employeeId, tenantId: auth.tenantId }).select('_id departmentId').lean();
  if (!employee) return null;
  const hasAll = auth.permissions.has('employees.view.all') || auth.permissions.has('*');
  if (!hasAll && !auth.departmentIds.includes(String(employee.departmentId))) return null;
  return employee;
}

contractsRouter.post('/employees/:employeeId/documents', requireAuth, requirePermission('documents.upload'), uploader.single('file'), async (request, response, next) => {
  const parsed = documentSchema.safeParse(request.body);
  if (!parsed.success || !request.file) return response.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Valid document metadata and one file are required' } });
  if (parsed.data.category === 'identity_document' && !request.auth.permissions.has('documents.sensitive.view') && !request.auth.permissions.has('*')) {
    return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'Sensitive document permission is required' } });
  }
  const mime = magicMime(request.file.buffer);
  if (!mime || mime !== request.file.mimetype || request.file.size < 1) return response.status(415).json({ error: { code: 'UNSUPPORTED_FILE', message: 'Only verified PDF, PNG, and JPEG files are accepted' } });
  try {
    const employee = await accessibleEmployee(request.auth, request.params.employeeId);
    if (!employee) return notFound(response);
    const storageKey = createStorageKey();
    const sha256 = await writePrivateFile(storageKey, request.file.buffer);
    try {
      const document = await HrDocument.create({
        tenantId: request.auth.tenantId, employeeId: employee._id, category: parsed.data.category,
        originalName: request.file.originalname.replace(/[\\/\0]/g, '_').slice(0, 255), storageKey,
        contentType: mime, sizeBytes: request.file.size, sha256, uploadedBy: request.auth.userId,
        expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : undefined,
      });
      await AuditEvent.create({ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'document.upload', resourceType: 'document', resourceId: String(document._id), outcome: 'success', metadata: { category: document.category, employeeId: String(employee._id) } });
      return response.status(201).json({ data: { id: String(document._id), employeeId: String(employee._id), category: document.category, originalName: document.originalName, contentType: document.contentType, sizeBytes: document.sizeBytes, uploadedAt: document.uploadedAt } });
    } catch (error) {
      await removePrivateFile(storageKey).catch(() => {});
      throw error;
    }
  } catch (error) { return next(error); }
});

contractsRouter.get('/employees/:employeeId/documents', requireAuth, requirePermission('documents.view'), async (request, response, next) => {
  try {
    const employee = await accessibleEmployee(request.auth, request.params.employeeId);
    if (!employee) return notFound(response);
    const documents = await HrDocument.find({ tenantId: request.auth.tenantId, employeeId: employee._id }).select('-storageKey -sha256').sort({ uploadedAt: -1 }).lean();
    const visible = documents.filter((document) => document.category !== 'identity_document' || request.auth.permissions.has('documents.sensitive.view') || request.auth.permissions.has('*'));
    return response.json({ data: visible });
  } catch (error) { return next(error); }
});

contractsRouter.get('/documents/:documentId/download', requireAuth, requirePermission('documents.view'), async (request, response, next) => {
  if (!objectId.test(request.params.documentId)) return notFound(response);
  try {
    const document = await HrDocument.findOne({ _id: request.params.documentId, tenantId: request.auth.tenantId }).select('+storageKey');
    if (!document) return notFound(response);
    if (document.category === 'identity_document' && !request.auth.permissions.has('documents.sensitive.view') && !request.auth.permissions.has('*')) return notFound(response);
    const employee = await accessibleEmployee(request.auth, String(document.employeeId));
    if (!employee) return notFound(response);
    await AuditEvent.create({ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'document.download', resourceType: 'document', resourceId: String(document._id), outcome: 'success' });
    response.setHeader('Content-Type', document.contentType);
    response.setHeader('Content-Length', document.sizeBytes);
    response.setHeader('Content-Disposition', `attachment; filename="${document.originalName.replace(/["\r\n]/g, '_')}"`);
    response.setHeader('Cache-Control', 'private, no-store');
    const stream = readPrivateFile(document.storageKey);
    stream.on('error', next);
    return stream.pipe(response);
  } catch (error) { return next(error); }
});

contractsRouter.post('/contracts', requireAuth, requirePermission('contracts.manage'), async (request, response, next) => {
  const parsed = contractSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid contract details' } });
  try {
    const employee = await accessibleEmployee(request.auth, parsed.data.employeeId);
    if (!employee) return notFound(response);
    if (parsed.data.documentId && !await HrDocument.exists({ _id: parsed.data.documentId, tenantId: request.auth.tenantId, employeeId: employee._id, category: 'contract' })) {
      return response.status(400).json({ error: { code: 'INVALID_DOCUMENT', message: 'Contract document must belong to this employee and tenant' } });
    }
    const contract = await Contract.create({ ...parsed.data, tenantId: request.auth.tenantId, startsAt: new Date(parsed.data.startsAt), endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined, createdBy: request.auth.userId });
    await AuditEvent.create({ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'contract.create', resourceType: 'contract', resourceId: String(contract._id), outcome: 'success' });
    return response.status(201).json({ data: contract });
  } catch (error) { return next(error); }
});

contractsRouter.get('/employees/:employeeId/contracts', requireAuth, requirePermission('contracts.view'), async (request, response, next) => {
  try {
    const employee = await accessibleEmployee(request.auth, request.params.employeeId);
    if (!employee) return notFound(response);
    const contracts = await Contract.find({ tenantId: request.auth.tenantId, employeeId: employee._id }).sort({ startsAt: -1 }).lean();
    return response.json({ data: contracts });
  } catch (error) { return next(error); }
});

contractsRouter.patch('/contracts/:contractId/activate', requireAuth, requirePermission('contracts.manage'), async (request, response, next) => {
  if (!objectId.test(request.params.contractId)) return notFound(response);
  try {
    const contract = await Contract.findOne({ _id: request.params.contractId, tenantId: request.auth.tenantId });
    if (!contract) return notFound(response);
    if (!await accessibleEmployee(request.auth, String(contract.employeeId))) return notFound(response);
    if (contract.status !== 'draft') return response.status(409).json({ error: { code: 'INVALID_STATE', message: 'Only draft contracts can be activated' } });
    contract.status = 'active';
    contract.activatedAt = new Date();
    await contract.save();
    await AuditEvent.create({ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'contract.activate', resourceType: 'contract', resourceId: String(contract._id), outcome: 'success' });
    return response.json({ data: contract });
  } catch (error) { return next(error); }
});

export { magicMime };