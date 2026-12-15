import mongoose from 'mongoose';
const { Schema, model, models } = mongoose;

const vacancySchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  departmentId: { type: Schema.Types.ObjectId, ref: 'Department', required: true },
  title: { type: String, required: true, trim: true, maxlength: 160 },
  description: { type: String, required: true, trim: true, maxlength: 12000 },
  employmentType: { type: String, enum: ['permanent', 'fixed_term', 'temporary', 'part_time', 'consultancy'], required: true },
  status: { type: String, enum: ['draft', 'open', 'closed', 'cancelled'], default: 'draft', required: true },
  closesAt: { type: Date },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  publishedAt: { type: Date },
}, { timestamps: true, strict: 'throw' });
vacancySchema.index({ tenantId: 1, status: 1, closesAt: 1 });

const candidateSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  firstName: { type: String, required: true, trim: true, maxlength: 100 },
  lastName: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
  phone: { type: String, trim: true, maxlength: 40 },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true, strict: 'throw' });
candidateSchema.index({ tenantId: 1, email: 1 });

const applicationSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  vacancyId: { type: Schema.Types.ObjectId, ref: 'Vacancy', required: true },
  candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true },
  stage: { type: String, enum: ['submitted', 'screening', 'shortlisted', 'interview', 'offer', 'offer_accepted', 'rejected', 'withdrawn'], default: 'submitted', required: true },
  submittedAt: { type: Date, required: true, default: Date.now },
  notes: { type: String, trim: true, maxlength: 4000 },
  stageChangedAt: { type: Date, required: true, default: Date.now },
  stageChangedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  stageHistory: [{
    stage: { type: String, enum: ['submitted', 'screening', 'shortlisted', 'interview', 'offer', 'offer_accepted', 'rejected', 'withdrawn'], required: true },
    changedAt: { type: Date, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, trim: true, maxlength: 4000 },
  }],
}, { timestamps: true, strict: 'throw' });
applicationSchema.index({ tenantId: 1, vacancyId: 1, candidateId: 1 }, { unique: true });
applicationSchema.index({ tenantId: 1, stage: 1, submittedAt: -1 });

const onboardingSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  applicationId: { type: Schema.Types.ObjectId, ref: 'Application', required: true, unique: true },
  candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', required: true },
  vacancyId: { type: Schema.Types.ObjectId, ref: 'Vacancy', required: true },
  status: { type: String, enum: ['pending', 'in_progress', 'completed', 'cancelled'], default: 'pending', required: true },
  tasks: [{ key: { type: String, required: true }, label: { type: String, required: true }, completedAt: Date, completedBy: { type: Schema.Types.ObjectId, ref: 'User' } }],
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true, strict: 'throw' });
onboardingSchema.index({ tenantId: 1, status: 1, createdAt: -1 });

export const Vacancy = models.Vacancy ?? model('Vacancy', vacancySchema);
export const Candidate = models.Candidate ?? model('Candidate', candidateSchema);
export const Application = models.Application ?? model('Application', applicationSchema);
export const Onboarding = models.Onboarding ?? model('Onboarding', onboardingSchema);