import mongoose from 'mongoose';
const { Schema, model, models } = mongoose;

const contractSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
  contractNumber: { type: String, required: true, trim: true, uppercase: true, maxlength: 64 },
  employmentType: { type: String, enum: ['permanent', 'fixed_term', 'temporary', 'part_time', 'consultancy'], required: true },
  startsAt: { type: Date, required: true },
  endsAt: { type: Date },
  status: { type: String, enum: ['draft', 'active', 'expired', 'terminated'], default: 'draft', required: true },
  documentId: { type: Schema.Types.ObjectId, ref: 'HrDocument' },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  activatedAt: Date,
}, { timestamps: true, strict: 'throw' });
contractSchema.index({ tenantId: 1, contractNumber: 1 }, { unique: true });
contractSchema.index({ tenantId: 1, employeeId: 1, startsAt: -1 });
contractSchema.index({ tenantId: 1, status: 1, endsAt: 1 });

const hrDocumentSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
  category: { type: String, enum: ['contract', 'appointment_letter', 'certificate', 'identity_document', 'promotion_letter', 'other'], required: true },
  originalName: { type: String, required: true, maxlength: 255 },
  storageKey: { type: String, required: true, unique: true, select: false },
  contentType: { type: String, required: true },
  sizeBytes: { type: Number, required: true, min: 1 },
  sha256: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  uploadedAt: { type: Date, required: true, default: Date.now },
  expiresAt: Date,
}, { timestamps: true, strict: 'throw' });
hrDocumentSchema.index({ tenantId: 1, employeeId: 1, category: 1, uploadedAt: -1 });

export const Contract = models.Contract ?? model('Contract', contractSchema);
export const HrDocument = models.HrDocument ?? model('HrDocument', hrDocumentSchema);